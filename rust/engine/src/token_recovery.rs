//! Independent bounded enrichment worker. Only Helius native account reads and
//! content-addressed metadata. Every result is a durable source receipt.
use crate::{ingestion::{Settings,Monitor as IntakeMonitor},token_identity as ident,tokens::{self,Job,Monitor}};
use meme_storage::{Handle,Prepared};
use serde_json::{json,Value};
use std::{collections::HashMap,net::{IpAddr,Ipv4Addr,SocketAddr},time::Duration};
use tokio::sync::watch;

fn public(ip:Ipv4Addr)->bool{
    let [a,b,c,_]=ip.octets();
    !(a==0||a==10||a==127||a>=224||(a==169&&b==254)||(a==172&&(16..=31).contains(&b))||
        (a==192&&(b==0||b==168))||(a==100&&(64..=127).contains(&b))||
        (a==198&&(b==18||b==19||b==51&&c==100))||(a==203&&b==0&&c==113))
}
async fn bounded(mut response:reqwest::Response,limit:usize)->Option<(String,Value)>{
    if !response.status().is_success(){return None;}
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.ok()?{
        if bytes.len()+chunk.len()>limit{return None;}bytes.extend_from_slice(&chunk);
    }
    let wire=String::from_utf8(bytes).ok()?;
    let value=serde_json::from_str(&wire).ok()?;Some((wire,value))
}
async fn metadata(job:&Job)->Option<Value>{
    let uri=job.uri.as_deref()?;
    for url in ident::metadata_urls(uri){
        let u=reqwest::Url::parse(&url).ok()?;let host=u.host_str()?.to_owned();
        let addresses=match tokio::time::timeout(Duration::from_secs(3),tokio::net::lookup_host((host.as_str(),443))).await{
            Ok(Ok(a))=>a.collect::<Vec<_>>(),_=>continue,
        };
        let ips:Vec<_>=addresses.into_iter().filter_map(|a|match a.ip(){IpAddr::V4(ip)=>Some(ip),_=>None}).collect();
        if ips.is_empty()||ips.iter().any(|ip|!public(*ip)){continue;}
        let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5)).resolve(&host,SocketAddr::new(IpAddr::V4(ips[0]),443)).build().ok()?;
        let Ok(res)=client.get(&url).header("Accept","application/json").send().await else{continue;};
        let Some((wire,value))=bounded(res,128*1024).await else{continue;};
        if value["image"].as_str().is_none_or(|s|ident::metadata_urls(s).is_empty()){continue;}
        return Some(json!({"type":"rust_token_metadata","source":"CONTENT_ADDRESSED_METADATA","at":tokens::now(),
            "key":job.key,"uri":uri,"gateway":url,"wire":wire,"metadata":value,"coverageComplete":false}));
    }
    None
}
async fn accounts(client:&reqwest::Client,settings:&Settings,jobs:&[Job])->(Vec<Value>,bool){
    let mut keys=Vec::new();let mut plans=Vec::new();
    for j in jobs{
        let addresses=if j.kind=="mint"{
            let (Some(curve),Some(meta))=(ident::curve(&j.key),ident::metadata(&j.key))else{continue;};
            vec![j.key.clone(),curve,meta]
        }else if j.kind=="pool"&&ident::key(&j.key).is_some(){vec![j.key.clone()]}
        else if j.kind=="vaults"{let Some((a,b))=j.uri.as_deref().and_then(|s|s.split_once(','))else{continue;};if ident::key(a).is_none()||ident::key(b).is_none(){continue;}vec![j.key.clone(),a.to_owned(),b.to_owned()]}
        else{continue;};
        if keys.len()+addresses.len()>72{break;}
        let offset=keys.len();let count=addresses.len();keys.extend(addresses);plans.push((j,offset,count));
    }
    if keys.is_empty(){return (vec![],false);}
    let response=client.post("https://mainnet.helius-rpc.com/").query(&[("api-key",settings.key.as_str())])
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"getMultipleAccounts","params":[keys,{"encoding":"base64","commitment":"confirmed"}]})).send().await;
    let response=match response{Ok(res)=>res,Err(_)=>return (vec![],false)};
    if response.status().as_u16()==429{return (vec![],true);}
    let Some((_,v))=bounded(response,2*1024*1024).await else{return (vec![],false);};
    if v["id"]!=1||v.get("error").is_some(){return (vec![],false);}
    let (Some(slot),Some(values))=(v["result"]["context"]["slot"].as_u64(),v["result"]["value"].as_array())else{return (vec![],false);};
    if values.len()!=keys.len(){return (vec![],false);}
    (plans.into_iter().map(|(j,offset,count)|json!({"type":"rust_token_account_recovery","source":"HELIUS_NATIVE_ACCOUNTS",
        "kind":j.kind,"key":j.key,"at":tokens::now(),"slot":slot,"addresses":&keys[offset..offset+count],
        "result":{"context":{"slot":slot},"value":&values[offset..offset+count]},"coverageComplete":false})).collect(),false)
}
async fn persist(store:&Handle,records:Vec<Value>)->bool{
    if records.is_empty(){return true;}
    let Ok(prepared)=tokio::task::spawn_blocking(move||records.into_iter().map(|v|Prepared::from_raw(serde_json::to_vec(&v).expect("JSON value serializes"))).collect::<Result<Vec<_>,_>>()).await else{return false;};
    let Ok(prepared)=prepared else{return false;};
    let mut batch=Vec::new();let mut weight=0;
    for p in prepared{
        if !batch.is_empty()&&(batch.len()>=meme_storage::MAX_BATCH_RECORDS||weight+p.weight()>meme_storage::MAX_BATCH_BYTES){
            if store.submit_enrichment(std::mem::take(&mut batch)).await.is_err(){return false;}weight=0;
        }
        weight+=p.weight();batch.push(p);
    }
    batch.is_empty()||store.submit_enrichment(batch).await.is_ok()
}
fn error(job:&Job,reason:&str)->Value{json!({"type":"rust_token_recovery_error","source":"RUST_TOKEN_RECOVERY","at":tokens::now(),"kind":job.kind,"key":job.key,"reason":reason,"coverageComplete":false})}
async fn account_lane(settings:Settings,store:Handle,monitor:Monitor,intake:IntakeMonitor,mut stop:watch::Receiver<bool>){
    let Ok(client)=reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(12)).redirect(reqwest::redirect::Policy::none()).build()else{return;};
    let mut recent=HashMap::<(String,String),i64>::new();
    let mut rpc_next=0_i64;
    while !*stop.borrow(){
        let at=tokens::now();recent.retain(|_,v|*v>at);
        let mut jobs=monitor.jobs();
        let demands=intake.hot_memory().recovery_demands();
        // Stable sort favors unresolved current market activity among due jobs.
        jobs.sort_by_cached_key(|j|std::cmp::Reverse(demands.get(&(j.kind.clone(),j.key.clone())).copied().unwrap_or(0)));
        let pressure=under_pressure(&intake,&store);
        let count=if pressure{12}else if settings.rpc_per_minute>=120{48}else{24};
        let mut selected:Vec<_>=jobs.iter().filter(|j|j.kind=="vaults").filter(|j|!recent.contains_key(&(j.kind.clone(),j.key.clone()))).take(if pressure{0}else{8}).cloned().collect();
        let remaining=count-selected.len();
        selected.extend(jobs.iter().filter(|j|j.kind=="mint"||j.kind=="pool").filter(|j|!recent.contains_key(&(j.kind.clone(),j.key.clone()))).take(remaining).cloned());
        if settings.rpc_per_minute>0&&!selected.is_empty()&&at>=rpc_next{
            // Two bounded account batches in flight, independent of metadata.
            let groups=24;
            let selected:Vec<_>=selected.into_iter().take(if settings.rpc_per_minute>=120{48}else{24}).collect();
            let tasks=selected.chunks(groups).map(|batch|{
                let client=&client;
                let settings=&settings;
                async move{(batch,accounts(client,settings,batch).await)}
            });
            let results=futures_util::future::join_all(tasks).await;
            let mut records=Vec::new();let mut limited=false;
            for (batch,(responses,rate_limited)) in results{
                limited|=rate_limited;
                for job in batch{
                    let response=responses.iter().find(|v|v["key"].as_str()==Some(job.key.as_str())&&v["kind"].as_str()==Some(job.kind.as_str())).cloned();
                    let ttl=if job.kind=="vaults"&&response.is_some(){15_000}else if response.is_some(){20_000}else{60_000};
                    recent.insert((job.kind.clone(),job.key.clone()),at+ttl);
                    records.push(response.unwrap_or_else(||error(job,if rate_limited{"RPC_RATE_LIMITED"}else{"RPC_ACCOUNT_UNAVAILABLE"})));
                }
            }
            rpc_next=tokens::now()+if limited{60_000}else{(120_000/settings.rpc_per_minute.max(1) as i64).max(if pressure{3000}else{1000})};
            if !persist(&store,records).await{return;}
        }
        tokio::select!{_=stop.changed()=>break,_=tokio::time::sleep(Duration::from_millis(500))=>{}}
    }
}
async fn metadata_lane(store:Handle,monitor:Monitor,intake:IntakeMonitor,mut stop:watch::Receiver<bool>){
    let mut recent=HashMap::<String,i64>::new();
    while !*stop.borrow(){
        let at=tokens::now();recent.retain(|_,v|*v>at);
        let pressure=under_pressure(&intake,&store);
        let jobs:Vec<_>=monitor.jobs().into_iter().filter(|j|j.kind=="metadata"&&!recent.contains_key(&j.key)).take(if pressure{2}else{8}).collect();
        for j in &jobs{recent.insert(j.key.clone(),at+60_000);}
        let records=futures_util::future::join_all(jobs.iter().map(|job|async{metadata(job).await.unwrap_or_else(||error(job,"METADATA_UNAVAILABLE"))})).await;
        if !persist(&store,records).await{return;}
        tokio::select!{_=stop.changed()=>break,_=tokio::time::sleep(Duration::from_millis(if pressure{2000}else{500}))=>{}}
    }
}
fn under_pressure(intake:&IntakeMonitor,store:&Handle)->bool{
    let live=intake.snapshot();let storage=store.status();
    live.input_queue_depth>=live.input_queue_capacity/2||live.prepared_queue_depth>=live.prepared_queue_capacity||storage.queued_batches>0||storage.metrics.last_commit_ms>100.0
}
pub async fn run(settings:Settings,store:Handle,monitor:Monitor,intake:IntakeMonitor,stop:watch::Receiver<bool>){
    tokio::join!(account_lane(settings,store.clone(),monitor.clone(),intake.clone(),stop.clone()),metadata_lane(store,monitor,intake,stop));
}
