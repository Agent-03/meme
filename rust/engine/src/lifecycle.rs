//! RUST.6A: durable registry of accepted canonical token/pool facts.
//! Monitoring classification is deliberately independent and unclassified.
//! All writes share the existing canonical projection transaction.
use rusqlite::{params,Connection,OptionalExtension,Transaction,OpenFlags};
use serde::{Serialize,Deserialize};
use std::path::Path;
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const APP:i64=0x4d525535;
const INDEX:&str="meme-token-v1.sqlite";
const SCHEMA:&str=r#"
CREATE TABLE lifecycle_meta(id INTEGER PRIMARY KEY CHECK(id=1),baseline_cursor INTEGER NOT NULL,baseline_hash TEXT,initialized_at_ms INTEGER NOT NULL);
CREATE TABLE lifecycle_registry(mint TEXT PRIMARY KEY,registered_at_ms INTEGER NOT NULL,registration_cursor INTEGER NOT NULL,
 registration_kind TEXT NOT NULL CHECK(registration_kind IN ('BASELINE','LIVE_EVIDENCE')),
 monitoring_state TEXT NOT NULL DEFAULT 'UNCLASSIFIED' CHECK(monitoring_state='UNCLASSIFIED'));
CREATE TABLE lifecycle_history(id INTEGER PRIMARY KEY,mint TEXT NOT NULL REFERENCES lifecycle_registry(mint),
 recorded_at_ms INTEGER NOT NULL,source_cursor INTEGER NOT NULL,evidence_kind TEXT NOT NULL,
 evidence_event_key TEXT REFERENCES event(key),evidence_received_at_ms INTEGER,evidence_slot INTEGER,
 has_token INTEGER NOT NULL CHECK(has_token IN (0,1)),identity_source TEXT,quote_mint TEXT,launch_at_ms INTEGER,complete_slot INTEGER,
 pool_count INTEGER NOT NULL CHECK(pool_count>=0),first_pool_slot INTEGER,
 CHECK((evidence_kind='BASELINE' AND evidence_event_key IS NULL AND evidence_received_at_ms IS NULL AND evidence_slot IS NULL)
 OR (evidence_kind!='BASELINE' AND evidence_received_at_ms IS NOT NULL AND evidence_slot IS NOT NULL)));
CREATE INDEX lifecycle_history_mint ON lifecycle_history(mint,id DESC);
CREATE INDEX lifecycle_history_event ON lifecycle_history(evidence_event_key,source_cursor) WHERE evidence_event_key IS NOT NULL;
CREATE UNIQUE INDEX lifecycle_baseline_once ON lifecycle_history(mint) WHERE evidence_kind='BASELINE';
CREATE UNIQUE INDEX lifecycle_evidence_once ON lifecycle_history(mint,source_cursor,evidence_kind,coalesce(evidence_event_key,'')) WHERE evidence_kind!='BASELINE';
CREATE VIEW lifecycle_facts AS
 SELECT k.mint,CASE WHEN t.mint IS NULL THEN 0 ELSE 1 END AS has_token,t.identity_source,t.quote AS quote_mint,
 t.launch_at AS launch_at_ms,t.complete_slot,coalesce(p.n,0) AS pool_count,p.first_slot AS first_pool_slot
 FROM (SELECT mint FROM token UNION SELECT mint FROM pool) k
 LEFT JOIN token t ON t.mint=k.mint
 LEFT JOIN (SELECT mint,count(*) AS n,min(slot) AS first_slot FROM pool GROUP BY mint) p ON p.mint=k.mint;
PRAGMA user_version=5;
"#;
#[derive(Debug,Clone,PartialEq,Eq,Serialize)]
#[serde(rename_all="camelCase")]
struct Facts{has_token:bool,identity_source:Option<String>,quote_mint:Option<String>,launch_at_ms:Option<i64>,complete_slot:Option<i64>,pool_count:i64,first_pool_slot:Option<i64>}
fn facts_row(r:&rusqlite::Row<'_>,offset:usize)->rusqlite::Result<Facts>{
    Ok(Facts{has_token:r.get(offset)?,identity_source:r.get(offset+1)?,quote_mint:r.get(offset+2)?,launch_at_ms:r.get(offset+3)?,
        complete_slot:r.get(offset+4)?,pool_count:r.get(offset+5)?,first_pool_slot:r.get(offset+6)?})
}
fn facts_for(db:&Connection,mint:&str)->Result<Facts>{
    Ok(db.prepare_cached("SELECT t.mint IS NOT NULL,t.identity_source,t.quote,t.launch_at,t.complete_slot,
        (SELECT count(*) FROM pool WHERE mint=?1),(SELECT min(slot) FROM pool WHERE mint=?1)
        FROM (SELECT ?1 AS mint) k LEFT JOIN token t ON t.mint=k.mint")?.query_row([mint],|r|facts_row(r,0))?)
}
pub(crate) fn migrate(tx:&Transaction<'_>,at:i64)->Result<()>{
    tx.execute_batch(SCHEMA)?;
    tx.execute("INSERT INTO lifecycle_meta SELECT 1,cursor,hash,?1 FROM checkpoint WHERE id=1",[at])?;
    tx.execute("INSERT INTO lifecycle_registry(mint,registered_at_ms,registration_cursor,registration_kind)
        SELECT mint,?1,(SELECT baseline_cursor FROM lifecycle_meta WHERE id=1),'BASELINE' FROM lifecycle_facts",[at])?;
    tx.execute("INSERT INTO lifecycle_history(mint,recorded_at_ms,source_cursor,evidence_kind,has_token,identity_source,quote_mint,launch_at_ms,complete_slot,pool_count,first_pool_slot)
        SELECT mint,?1,(SELECT baseline_cursor FROM lifecycle_meta WHERE id=1),'BASELINE',has_token,identity_source,quote_mint,launch_at_ms,complete_slot,pool_count,first_pool_slot FROM lifecycle_facts",[at])?;
    Ok(())
}
pub(crate) struct Evidence<'a>{pub receipt:i64,pub event_key:Option<&'a str>,pub kind:&'static str,pub received:i64,pub slot:i64}
pub(crate) fn record(tx:&Transaction<'_>,mint:&str,e:Evidence<'_>)->Result<()>{
    let facts=facts_for(tx,mint)?;
    if !facts.has_token&&facts.pool_count==0{return Err("lifecycle evidence has no canonical token or pool".into());}
    let previous=tx.prepare_cached("SELECT has_token,identity_source,quote_mint,launch_at_ms,complete_slot,pool_count,first_pool_slot
        FROM lifecycle_history WHERE mint=?1 ORDER BY id DESC LIMIT 1")?.query_row([mint],|r|facts_row(r,0)).optional()?;
    // Account refreshes with unchanged lifecycle facts do not amplify writes.
    // Accepted chain events are retained even when facts were already known
    // from a later account read; their actual receipt and event key are useful.
    if e.event_key.is_none()&&previous.as_ref()==Some(&facts){return Ok(());}
    let at=crate::tokens::now();
    tx.prepare_cached("INSERT OR IGNORE INTO lifecycle_registry(mint,registered_at_ms,registration_cursor,registration_kind) VALUES(?1,?2,?3,'LIVE_EVIDENCE')")?.execute(params![mint,at,e.receipt])?;
    tx.prepare_cached("INSERT INTO lifecycle_history(mint,recorded_at_ms,source_cursor,evidence_kind,evidence_event_key,evidence_received_at_ms,evidence_slot,
        has_token,identity_source,quote_mint,launch_at_ms,complete_slot,pool_count,first_pool_slot)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)")?.execute(params![mint,at,e.receipt,e.kind,e.event_key,e.received,e.slot,
        facts.has_token,facts.identity_source,facts.quote_mint,facts.launch_at_ms,facts.complete_slot,facts.pool_count,facts.first_pool_slot])?;
    Ok(())
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct Entry{
    mint:String,registered_at_ms:i64,registration_cursor:i64,registration_kind:String,monitoring_state:String,
    identity_status:&'static str,protocol_state:&'static str,quote_supported:Option<bool>,facts:Facts,
    identity_slot:Option<i64>,last_seen_at_ms:Option<i64>,name:Option<String>,symbol:Option<String>,creator:Option<String>,
    image_url:Option<String>,last_history_id:i64,
}
fn entry(r:&rusqlite::Row<'_>)->rusqlite::Result<Entry>{
    let facts=facts_row(r,5)?;
    let identity_status=match facts.identity_source.as_deref(){
        Some("NATIVE_CREATE_EVENT")=>"VERIFIED_LAUNCH_IDENTITY",
        Some("VERIFIED_ACCOUNT_READ")=>"VERIFIED_ACCOUNT_IDENTITY",
        _ if facts.has_token=>"PROTOCOL_FACTS_ONLY",
        _=>"POOL_MAPPING_ONLY",
    };
    let protocol_state=match (facts.launch_at_ms,facts.complete_slot,facts.pool_count){
        (_,Some(_),n) if n>0=>"CURVE_COMPLETE_WITH_CANONICAL_POOL",
        (_,Some(_),_)=>"CURVE_COMPLETE_POOL_UNCONFIRMED",
        (_,None,n) if n>0=>"CANONICAL_POOL_OBSERVED_COMPLETION_UNKNOWN",
        (Some(_),None,_)=>"LAUNCH_OBSERVED_COMPLETION_UNKNOWN",
        _=>"PROTOCOL_STAGE_UNKNOWN",
    };
    let quote_supported=facts.quote_mint.as_ref().map(|q|crate::token_identity::quote(q).is_some());
    Ok(Entry{mint:r.get(0)?,registered_at_ms:r.get(1)?,registration_cursor:r.get(2)?,registration_kind:r.get(3)?,monitoring_state:r.get(4)?,
        identity_status,protocol_state,quote_supported,facts,identity_slot:r.get(12)?,last_seen_at_ms:r.get::<_,Option<i64>>(13)?.filter(|n|*n>0),
        name:r.get(14)?,symbol:r.get(15)?,creator:r.get(16)?,image_url:r.get(17)?,last_history_id:r.get(18)?})
}
const ENTRY_SELECT:&str="SELECT r.mint,r.registered_at_ms,r.registration_cursor,r.registration_kind,r.monitoring_state,
 h.has_token,h.identity_source,h.quote_mint,h.launch_at_ms,h.complete_slot,h.pool_count,h.first_pool_slot,
 t.identity_slot,t.last_seen,t.name,t.symbol,t.creator,t.image,h.id
 FROM lifecycle_registry r JOIN lifecycle_history h ON h.id=(SELECT id FROM lifecycle_history WHERE mint=r.mint ORDER BY id DESC LIMIT 1)
 LEFT JOIN token t ON t.mint=r.mint";
#[derive(Deserialize,Default)]
pub struct Query{pub mint:Option<String>,pub after:Option<String>,pub before_id:Option<i64>,pub limit:Option<usize>}
pub fn valid_query(q:&Query)->bool{
    q.mint.as_ref().is_none_or(|m|crate::token_identity::key(m).is_some())
        &&q.after.as_ref().is_none_or(|m|crate::token_identity::key(m).is_some())
        &&!(q.mint.is_some()&&q.after.is_some())
        &&q.before_id.is_none_or(|id|id>0)
        &&q.limit.is_none_or(|n|(1..=500).contains(&n))
}
pub(crate) fn open_read(directory:&Path)->Result<Connection>{
    let path=directory.join(INDEX);let m=std::fs::symlink_metadata(&path)?;
    if !m.is_file()||m.file_type().is_symlink(){return Err("unsafe lifecycle index path".into());}
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON;")?;
    let id:i64=db.pragma_query_value(None,"application_id",|r|r.get(0))?;
    let version:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
    if id!=APP||!(5..=6).contains(&version){return Err("lifecycle schema unavailable".into());}
    Ok(db)
}
#[derive(Clone,Copy)]
pub enum Route{Status,Registry,History}
pub fn read(directory:&Path,route:Route,q:Query)->Result<Option<serde_json::Value>>{
    let mut db=open_read(directory)?;let tx=db.transaction()?;
    let cursor:i64=tx.query_row("SELECT cursor FROM checkpoint WHERE id=1",[],|r|r.get(0))?;
    let result=match route{
        Route::Status=>{
            let (base,hash,initialized):(i64,Option<String>,i64)=tx.query_row("SELECT baseline_cursor,baseline_hash,initialized_at_ms FROM lifecycle_meta WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            let (registered,baseline,live):(i64,i64,i64)=tx.query_row("SELECT count(*),count(CASE WHEN registration_kind='BASELINE' THEN 1 END),count(CASE WHEN registration_kind='LIVE_EVIDENCE' THEN 1 END) FROM lifecycle_registry",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            let history:i64=tx.query_row("SELECT count(*) FROM lifecycle_history",[],|r|r.get(0))?;
            serde_json::json!({"phase":"RUST.6A","healthy":true,"projectionCursor":cursor,"baselineCursor":base,"baselineHash":hash,"initializedAtMs":initialized,
                "registeredTokens":registered,"baselineTokens":baseline,"liveRegisteredTokens":live,"historyRecords":history,
                "monitoringClassificationEnabled":false,"retirementEnabled":false,"coverageComplete":false,"executionReady":false})
        }
        Route::Registry=>{
            let limit=q.limit.unwrap_or(100);
            let sql=if q.mint.is_some(){format!("{ENTRY_SELECT} WHERE r.mint=?1 ORDER BY r.mint LIMIT ?2")}
                else{format!("{ENTRY_SELECT} WHERE r.mint>?1 ORDER BY r.mint LIMIT ?2")};
            let key=q.mint.as_deref().or(q.after.as_deref()).unwrap_or("");
            let mut stmt=tx.prepare(&sql)?;
            let mut entries=stmt.query_map(params![key,limit+1],entry)?.collect::<rusqlite::Result<Vec<_>>>()?;
            let more=entries.len()>limit;entries.truncate(limit);
            if q.mint.is_some()&&entries.is_empty(){return Ok(None);}
            let next=if more{entries.last().map(|e|e.mint.clone())}else{None};
            serde_json::json!({"phase":"RUST.6A","projectionCursor":cursor,"tokens":entries,"nextAfter":next,"coverageComplete":false,"executionReady":false})
        }
        Route::History=>{
            let Some(mint)=q.mint else{return Err("mint required".into());};
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM lifecycle_registry WHERE mint=?1)",[&mint],|r|r.get(0))?;
            if !exists{return Ok(None);}
            let limit=q.limit.unwrap_or(100);
            let mut stmt=tx.prepare("SELECT id,recorded_at_ms,source_cursor,evidence_kind,evidence_event_key,evidence_received_at_ms,evidence_slot,
                has_token,identity_source,quote_mint,launch_at_ms,complete_slot,pool_count,first_pool_slot FROM lifecycle_history
                WHERE mint=?1 AND (?2 IS NULL OR id<?2) ORDER BY id DESC LIMIT ?3")?;
            let mut records=stmt.query_map(params![mint,q.before_id,limit+1],|r|{
                let kind:String=r.get(3)?;let source_cursor:i64=r.get(2)?;
                Ok(serde_json::json!({"id":r.get::<_,i64>(0)?,"recordedAtMs":r.get::<_,i64>(1)?,"sourceCursor":source_cursor,
                    "evidenceKind":kind,"sourceReceiptId":(kind!="BASELINE").then_some(source_cursor),
                    "evidenceEventKey":r.get::<_,Option<String>>(4)?,"evidenceReceivedAtMs":r.get::<_,Option<i64>>(5)?,"evidenceSlot":r.get::<_,Option<i64>>(6)?,
                    "facts":facts_row(r,7)?}))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            let more=records.len()>limit;records.truncate(limit);
            let next=if more{records.last().and_then(|v|v["id"].as_i64())}else{None};
            serde_json::json!({"phase":"RUST.6A","projectionCursor":cursor,"mint":mint,"history":records,"nextBeforeId":next,"coverageComplete":false})
        }
    };
    tx.commit()?;Ok(Some(result))
}
