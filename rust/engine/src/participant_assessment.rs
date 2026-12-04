//! Category 6 research features. Observed relationships are not ownership labels.
//! Current snapshot assessments are not causal historical replay.
use crate::{participant::{Result,require},participant_runtime::actor_state,token_identity::key};
use rusqlite::{Connection,params};
use serde_json::{Value,json};
use std::{path::Path,collections::{BTreeMap,BTreeSet}};
pub const VERSION:&str="RUST-PARTICIPANT-ASSESSMENT-1";
const MAX_MEMBERS:usize=12;
fn scope(db:&Connection)->Result<Value>{
 let (rowid,receipt,native,start,native_start,sealed):(i64,i64,i64,i64,i64,i64)=db.query_row("SELECT rowid_cursor,receipt_cursor,native_cursor,start_rowid,native_start,max_slot-64 FROM meta WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
 Ok(json!({"canonicalRowid":rowid,"projectionReceiptCursor":receipt,"nativeReceiptCursor":native,"startExclusiveRowid":start,"nativeStartExclusive":native_start,"sealedThroughSlot":sealed,"coverageComplete":false,"historicalCausalityVerified":false}))
}
fn count(db:&Connection,sql:&str,w:&str)->Result<i64>{Ok(db.query_row(sql,[w],|r|r.get(0))?)}
pub fn attribution(db:&Connection,w:&str)->Result<Value>{
 let (total,matched,payer,signer,other,conflict,wrong_slot,failed):(i64,i64,i64,i64,i64,i64,i64,i64)=db.query_row(
 "SELECT count(*),coalesce(sum(t.conflict=0 AND t.slot=a.slot AND t.succeeded=1),0),coalesce(sum(t.conflict=0 AND t.slot=a.slot AND t.succeeded=1 AND t.payer=a.wallet),0),coalesce(sum(t.conflict=0 AND t.slot=a.slot AND t.succeeded=1 AND t.payer<>a.wallet AND s.wallet IS NOT NULL),0),coalesce(sum(t.conflict=0 AND t.slot=a.slot AND t.succeeded=1 AND t.payer<>a.wallet AND s.wallet IS NULL),0),coalesce(sum(t.conflict=1),0),coalesce(sum(t.conflict=0 AND t.slot<>a.slot),0),coalesce(sum(t.conflict=0 AND t.slot=a.slot AND t.succeeded=0),0) FROM trade_actor a LEFT JOIN native_tx t ON a.signature=t.signature LEFT JOIN native_signer s ON s.signature=t.signature AND s.wallet=a.wallet WHERE a.wallet=?1",[w],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?)))?;
 require(payer+signer+other==matched&&matched+conflict+wrong_slot+failed<=total,"native attribution conservation")?;
 let observed=matched+conflict+wrong_slot+failed;
 let mut witnesses=vec![];{let mut q=db.prepare("SELECT a.signature,a.slot,a.first_rowid,a.last_rowid,t.receipt,t.receipt_hash,t.payer,s.wallet IS NOT NULL FROM trade_actor a JOIN native_tx t ON a.signature=t.signature AND a.slot=t.slot AND t.conflict=0 AND t.succeeded=1 LEFT JOIN native_signer s ON s.signature=t.signature AND s.wallet=a.wallet WHERE a.wallet=?1 ORDER BY a.last_rowid DESC LIMIT 10")?;let mut rs=q.query([w])?;while let Some(r)=rs.next()?{witnesses.push(json!({"signature":r.get::<_,String>(0)?,"slot":r.get::<_,i64>(1)?,"firstRowid":r.get::<_,i64>(2)?,"lastRowid":r.get::<_,i64>(3)?,"nativeReceipt":r.get::<_,i64>(4)?,"nativeHash":r.get::<_,String>(5)?,"payer":r.get::<_,String>(6)?,"canonicalWalletSigned":r.get::<_,bool>(7)?}));}}
 Ok(json!({"unit":"SIGNATURE_WALLET_SLOT","canonicalGroups":total,"matchedSuccessfulNativeGroups":matched,"walletFeePayer":payer,"walletOtherSigner":signer,"walletNotSigner":other,"conflicting":conflict,"slotMismatch":wrong_slot,"nativeFailed":failed,"missingNative":total-observed,"matchFraction":if total>0{Some(matched as f64/total as f64)}else{None},"recentWitnesses":witnesses,"nonSignerMeansIntermediaryVerified":false,"ownershipVerified":false}))
}
pub fn behavior(db:&Connection,w:&str)->Result<Value>{
 let (groups,slots,events,multi,max_per,first,last):(i64,i64,i64,i64,i64,Option<i64>,Option<i64>)=db.query_row("SELECT coalesce(sum(n),0),count(*),coalesce(sum(events),0),coalesce(sum(n>=3),0),coalesce(max(n),0),min(slot),max(slot) FROM (SELECT slot,count(*) n,sum(buys+sells) events FROM trade_actor WHERE wallet=?1 GROUP BY slot)",[w],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))?;
 let creators=count(db,"SELECT count(DISTINCT mint) FROM creator_registry WHERE creator=?1",w)?;
 let recipients=count(db,"SELECT count(DISTINCT l.b) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.a=?1 AND l.kind='OBSERVED_SOL_TRANSFER'",w)?;
 let sources=count(db,"SELECT count(DISTINCT l.a) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.b=?1 AND l.kind='OBSERVED_SOL_TRANSFER'",w)?;
 let paid=count(db,"SELECT count(*) FROM native_tx WHERE payer=?1 AND conflict=0",w)?;
 let sponsored=count(db,"SELECT count(DISTINCT s.wallet) FROM native_signer s JOIN native_tx t ON t.signature=s.signature AND t.conflict=0 WHERE t.payer=?1 AND s.wallet<>?1",w)?;
 let (creator_trades,first_buy):(i64,Option<i64>)=db.query_row("SELECT coalesce((SELECT declared_creator_trades FROM wallets WHERE wallet=?1),0),min(CASE WHEN buys>0 THEN slot END) FROM trade_actor WHERE wallet=?1",[w],|r|Ok((r.get(0)?,r.get(1)?)))?;
 let burst=groups>=100&&slots>=20&&multi>=10&&max_per>=3&&multi*5>=slots;
 let service=recipients>64||sponsored>16;
 let a=attribution(db,w)?;let non_signer=a["walletNotSigner"].as_i64().unwrap_or(0);let matched=a["matchedSuccessfulNativeGroups"].as_i64().unwrap_or(0);
 let mediated=matched>=10&&non_signer*5>=matched*4;
 let funding_before=if let Some(slot)=first_buy{db.query_row("SELECT count(DISTINCT l.signature) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.kind='OBSERVED_SOL_TRANSFER' AND l.b=?1 AND t.slot<?2",params![w,slot],|r|r.get::<_,i64>(0))?}else{0};
 Ok(json!({"observedTradeEvents":events,"signatureSlotGroups":groups,"activeSlots":slots,"slotsWithAtLeastThreeTransactions":multi,"maximumTransactionsInSlot":max_per,"firstObservedSlot":first,"lastObservedSlot":last,"firstObservedBuySlot":first_buy,"declaredCreatorMints":creators,"declaredCreatorTradeEvents":creator_trades,"observedTransferRecipients":recipients,"observedTransferSources":sources,"observedFeePayerTransactions":paid,"otherSignersOnPaidTransactions":sponsored,"preFirstObservedBuyIncomingTransferTransactions":funding_before,"flags":{"burstActivityCandidate":burst,"highFanoutServiceLikeCandidate":service,"predominantlyNonSignerTradeAddressCandidate":mediated,"declaredCreatorObserved":creators>0},"automationVerified":false,"serviceIdentityVerified":false,"initialFundingVerified":false,"attribution":a}))
}
fn pair(db:&Connection,a:&str,b:&str,exclude_mint:Option<&str>)->Result<Value>{
 let (a,b)=if a<b{(a,b)}else{(b,a)};
 let (co,mints):(i64,i64)=db.query_row("SELECT count(*),count(DISTINCT mint) FROM coentry WHERE a=?1 AND b=?2 AND (?3 IS NULL OR mint<>?3)",params![a,b,exclude_mint],|r|Ok((r.get(0)?,r.get(1)?)))?;
 let co_signed:i64=db.query_row("SELECT count(DISTINCT s.signature) FROM native_signer s JOIN native_signer p ON p.signature=s.signature JOIN native_tx t ON t.signature=s.signature AND t.conflict=0 AND t.succeeded=1 WHERE s.wallet=?1 AND p.wallet=?2",params![a,b],|r|r.get(0))?;
 let direct:i64=db.query_row("SELECT count(DISTINCT l.signature) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.kind='OBSERVED_SOL_TRANSFER' AND ((l.a=?1 AND l.b=?2) OR (l.a=?2 AND l.b=?1))",params![a,b],|r|r.get(0))?;
 let shared_creators:i64=db.query_row("SELECT count(DISTINCT x.mint) FROM creator_registry x JOIN creator_registry y ON y.mint=x.mint WHERE x.creator=?1 AND y.creator=?2",params![a,b],|r|r.get(0))?;
 let mut sources=vec![];let mut hub_sources=0i64;let mut before_sources=0i64;
 // Strictly before each address's first observed buy; never initial funding.
 let first_a:Option<i64>=db.query_row("SELECT min(slot) FROM trade_actor WHERE wallet=?1 AND buys>0",[a],|r|r.get(0))?;
 let first_b:Option<i64>=db.query_row("SELECT min(slot) FROM trade_actor WHERE wallet=?1 AND buys>0",[b],|r|r.get(0))?;
 if let (Some(fa),Some(fb))=(first_a,first_b){
  let mut q=db.prepare("SELECT DISTINCT x.a FROM native_link x JOIN native_tx tx ON tx.signature=x.signature AND tx.conflict=0 JOIN native_link y ON y.a=x.a AND y.kind='OBSERVED_SOL_TRANSFER' JOIN native_tx ty ON ty.signature=y.signature AND ty.conflict=0 WHERE x.kind='OBSERVED_SOL_TRANSFER' AND x.b=?1 AND y.b=?2 AND tx.slot<?3 AND ty.slot<?4 AND x.a<>?1 AND x.a<>?2 ORDER BY x.a LIMIT 65")?;
  let mut rs=q.query(params![a,b,fa,fb])?;while let Some(r)=rs.next()?{let src:String=r.get(0)?;let fan=count(db,"SELECT count(DISTINCT l.b) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.a=?1 AND l.kind='OBSERVED_SOL_TRANSFER'",&src)?;
   before_sources+=1;if fan>64{hub_sources+=1;}else{sources.push(json!({"source":src,"observedFanout":fan}));}}
 }
 let fan_a=count(db,"SELECT count(DISTINCT s.wallet) FROM native_signer s JOIN native_tx t ON t.signature=s.signature AND t.conflict=0 WHERE t.payer=?1 AND s.wallet<>?1",a)?;
 let fan_b=count(db,"SELECT count(DISTINCT s.wallet) FROM native_signer s JOIN native_tx t ON t.signature=s.signature AND t.conflict=0 WHERE t.payer=?1 AND s.wallet<>?1",b)?;
 let recipient_a=count(db,"SELECT count(DISTINCT l.b) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.a=?1 AND l.kind='OBSERVED_SOL_TRANSFER'",a)?;
 let recipient_b=count(db,"SELECT count(DISTINCT l.b) FROM native_link l JOIN native_tx t ON t.signature=l.signature AND t.conflict=0 WHERE l.a=?1 AND l.kind='OBSERVED_SOL_TRANSFER'",b)?;
 let hub=fan_a>16||fan_b>16||recipient_a>64||recipient_b>64;
 // Non-probabilistic rule: both direct native evidence types must be present,
 // or repeated co-signing plus repeated co-entry outside the queried mint.
 // Never use shared funding/co-entry alone to discount address counts.
 let strong=!hub&&(co_signed>0&&direct>0||co_signed>=2&&co>=3&&mints>=2);
 let label=if hub{"SERVICE_LIKE_ENDPOINT_SUPPRESSED"}else if strong{"MULTIPLE_RELATIONSHIP_WITNESS_TYPES"}else if co_signed>0||direct>0{"DIRECT_NATIVE_RELATIONSHIP"}else if !sources.is_empty()||co>=3&&mints>=2{"BEHAVIORAL_OR_SHARED_SOURCE_HYPOTHESIS"}else{"INSUFFICIENT_RELATIONSHIP_EVIDENCE"};
 Ok(json!({"a":a,"b":b,"coentryWitnesses":co,"distinctCoentryMints":mints,"excludedMint":exclude_mint,"successfulCoSignedTransactions":co_signed,"directSolTransferTransactions":direct,"sharedDeclaredCreatorMints":shared_creators,"sharedPreObservedBuySources":sources,"sharedPreObservedBuySourcesScanned":before_sources,"highFanoutSourcesSuppressed":hub_sources,"sharedSourceScanCapped":before_sources==65,"serviceLikeEndpointSuppressed":hub,"evidenceLabel":label,"scenarioLink":strong,"confidenceCalibrated":false,"coordinationVerified":false,"ownershipVerified":false}))
}
pub fn wallet(root:&Path,w:&str)->Result<Value>{require(key(w).is_some(),"invalid wallet")?;let db=actor_state(root)?;Ok(json!({"version":VERSION,"wallet":w,"scope":scope(&db)?,"behavior":behavior(&db,w)?,"executionReady":false}))}
pub fn relationship(root:&Path,a:&str,b:&str)->Result<Value>{require(a!=b&&key(a).is_some()&&key(b).is_some(),"invalid relationship endpoints")?;let db=actor_state(root)?;Ok(json!({"version":VERSION,"scope":scope(&db)?,"relationship":pair(&db,a,b,None)?,"executionReady":false}))}
// Complete-link deterministic scenario, not a transitive entity merge.
fn groups(members:&[String],links:&BTreeSet<(String,String)>)->Vec<Vec<String>>{
 let mut result:Vec<Vec<String>>=vec![];
 for w in members{
  if let Some(g)=result.iter_mut().find(|g|g.iter().all(|p|links.contains(&(std::cmp::min(p,w).to_owned(),std::cmp::max(p,w).to_owned())))){g.push(w.clone())}else{result.push(vec![w.clone()])}
 }result
}
pub fn convergence(root:&Path,mint:&str,wallet_view:&Value)->Result<Value>{
 require(key(mint).is_some(),"invalid mint")?;
 let db=actor_state(root)?;let context=scope(&db)?;
 let rowid=wallet_view["rowid"].as_i64().ok_or("wallet cursor unavailable")?;
 let p_rowid=context["canonicalRowid"].as_i64().ok_or("participant cursor unavailable")?;
 if wallet_view["current"]!=true||wallet_view["token"]["mint"].as_str()!=Some(mint){return Ok(json!({"version":VERSION,"available":false,"reason":"WALLET_VIEW_NOT_CURRENT","scope":context,"executionReady":false}))}
 let windows=wallet_view["token"]["windows"].as_array().ok_or("wallet windows unavailable")?;
 require(windows.len()<=6,"window budget")?;
 let mut all=BTreeSet::new();for win in windows{if let Some(m)=win["state"]["candidateMembers"].as_array(){for member in m{if member["distinctTransactionEligible"]==true{if let Some(w)=member["wallet"].as_str(){require(key(w).is_some(),"invalid candidate wallet")?;all.insert(w.to_owned());}}}}}
 if all.len()>MAX_MEMBERS{return Ok(json!({"version":VERSION,"available":false,"reason":"CANDIDATE_BUDGET_EXCEEDED","candidateAddresses":all.len(),"scope":context,"executionReady":false}))}
 // Only publish a scenario when participant cursor covers the wallet snapshot.
 // It may contain newer evidence: explicitly current retrospective, not causal.
 if p_rowid<rowid{return Ok(json!({"version":VERSION,"available":false,"reason":"PARTICIPANT_CURSOR_BEHIND_WALLET","walletRowid":rowid,"scope":context,"executionReady":false}))}
 let all:Vec<_>=all.into_iter().collect();let mut links=BTreeSet::new();let mut assessments=BTreeMap::new();
 for(i,a)in all.iter().enumerate(){for b in &all[i+1..]{let p=pair(&db,a,b,Some(mint))?;if p["scenarioLink"]==true{links.insert((a.clone(),b.clone()));}assessments.insert((a.clone(),b.clone()),p);}}
 let mut out=vec![];
 for win in windows{
  let mut members:BTreeSet<String>=BTreeSet::new();if let Some(m)=win["state"]["candidateMembers"].as_array(){for member in m{if member["distinctTransactionEligible"]==true{if let Some(w)=member["wallet"].as_str(){members.insert(w.to_owned());}}}}
  let members:Vec<_>=members.into_iter().collect();
  let expected=win["state"]["distinctTransactionCandidateAddresses"].as_u64().unwrap_or(0);require(expected==members.len() as u64,"wallet eligible membership mismatch")?;let grouped=groups(&members,&links);
  out.push(json!({"windowMs":win["windowMs"],"rawCandidateAddresses":win["state"]["candidateAccumulatingAddresses"].as_u64().unwrap_or(0),"eligibleCandidateAddresses":members.len(),"walletDistinctTransactionCandidateAddresses":win["state"]["distinctTransactionCandidateAddresses"],"hypotheticalRelationshipGroups":grouped.len(),"scenarioGroups":grouped,"scenarioDiscount":members.len()-grouped.len(),"independentEntityCount":null,"ownershipVerified":false}));
 }
 Ok(json!({"version":VERSION,"available":true,"scope":context,"walletRowid":rowid,"mint":mint,"scenario":"CURRENT_RELATIONSHIP_SENSITIVITY_NOT_INDEPENDENT_OWNER_COUNT","windows":out,"pairAssessments":assessments.into_values().collect::<Vec<_>>(),"executionReady":false}))
}
pub fn inventory(root:&Path)->Result<Value>{
 let db=actor_state(root)?;let total:i64=db.query_row("SELECT count(*) FROM trade_actor",[],|r|r.get(0))?;
 let matched:i64=db.query_row("SELECT count(*) FROM native_tx t JOIN trade_actor a ON a.signature=t.signature AND a.slot=t.slot WHERE t.conflict=0 AND t.succeeded=1",[],|r|r.get(0))?;
 let non_signer:i64=db.query_row("SELECT count(*) FROM native_tx t JOIN trade_actor a ON a.signature=t.signature AND a.slot=t.slot LEFT JOIN native_signer s ON s.signature=t.signature AND s.wallet=a.wallet WHERE t.conflict=0 AND t.succeeded=1 AND s.wallet IS NULL",[],|r|r.get(0))?;
 let pair_count:i64=db.query_row("SELECT count(*) FROM (SELECT a,b FROM coentry GROUP BY a,b HAVING count(*)>=3 AND count(DISTINCT mint)>=2)",[],|r|r.get(0))?;
 let mut examples=vec![];{let mut q=db.prepare("SELECT a.wallet,count(*) n FROM native_tx t JOIN trade_actor a ON a.signature=t.signature AND a.slot=t.slot WHERE t.conflict=0 AND t.succeeded=1 GROUP BY a.wallet ORDER BY n DESC,a.wallet LIMIT 8")?;let mut rs=q.query([])?;while let Some(r)=rs.next()?{let w:String=r.get(0)?;examples.push(json!({"wallet":w,"behavior":behavior(&db,&w)?}));}}
 let mut pairs=vec![];{let mut q=db.prepare("SELECT a,b FROM coentry GROUP BY a,b HAVING count(*)>=3 AND count(DISTINCT mint)>=2 ORDER BY count(*) DESC,a,b LIMIT 8")?;let mut rs=q.query([])?;while let Some(r)=rs.next()?{pairs.push(pair(&db,&r.get::<_,String>(0)?,&r.get::<_,String>(1)?,None)?);}}
 Ok(json!({"version":VERSION,"scope":scope(&db)?,"canonicalActorGroups":total,"nativeMatchedGroups":matched,"nativeMatchedNonSignerGroups":non_signer,"repeatedMultiMintPairs":pair_count,"sampleAttributedWallets":examples,"sampleRepeatedPairs":pairs,"executionReady":false}))
}
#[cfg(test)]mod tests{
 use super::*;
 #[test]fn no_transitive_merge(){let m=vec!["a".into(),"b".into(),"c".into()];let l=BTreeSet::from([("a".into(),"b".into()),("b".into(),"c".into())]);assert_eq!(groups(&m,&l),vec![vec!["a","b"],vec!["c"]]);}
 #[test]fn complete_link_scenario(){let m=vec!["a".into(),"b".into(),"c".into()];let l=BTreeSet::from([("a".into(),"b".into()),("b".into(),"c".into()),("a".into(),"c".into())]);assert_eq!(groups(&m,&l),vec![vec!["a","b","c"]]);assert_eq!(groups(&m,&BTreeSet::new()).len(),3);}

 fn fixture()->Connection{
  let db=Connection::open_in_memory().unwrap();
  db.execute_batch("CREATE TABLE trade_actor(signature TEXT,wallet TEXT,slot INTEGER,first_rowid INTEGER,last_rowid INTEGER,buys INTEGER,sells INTEGER);
  CREATE TABLE native_tx(signature TEXT,slot INTEGER,receipt INTEGER,receipt_hash TEXT,payer TEXT,succeeded INTEGER,conflict INTEGER);
  CREATE TABLE native_signer(signature TEXT,wallet TEXT);
  CREATE TABLE native_link(signature TEXT,kind TEXT,a TEXT,b TEXT,witness TEXT,amount TEXT);
  CREATE TABLE creator_registry(mint TEXT,creator TEXT);
  CREATE TABLE coentry(a TEXT,b TEXT,mint TEXT,slot INTEGER);
  INSERT INTO trade_actor VALUES('p','a',100,1,1,1,0),('s','a',101,2,2,1,0),('n','a',102,3,3,1,0),('c','a',103,4,4,1,0),('x','a',104,5,5,1,0),('f','a',105,6,6,1,0),('m','a',106,7,7,1,0),('b','b',100,8,8,1,0);
  INSERT INTO native_tx VALUES('p',100,1,'h','a',1,0),('s',101,2,'h','b',1,0),('n',102,3,'h','b',1,0),('c',103,4,'h','a',1,1),('x',999,5,'h','a',1,0),('f',105,6,'h','a',0,0);
  INSERT INTO native_signer VALUES('p','a'),('s','a'),('s','b'),('n','b'),('c','a'),('x','a'),('f','a');").unwrap();
  db
 }
 #[test]fn all_native_attribution_categories_conserved(){
  let db=fixture();let a=attribution(&db,"a").unwrap();assert_eq!(a["canonicalGroups"],7);assert_eq!(a["matchedSuccessfulNativeGroups"],3);
  for k in ["walletFeePayer","walletOtherSigner","walletNotSigner","conflicting","slotMismatch","nativeFailed","missingNative"]{assert_eq!(a[k],1,"{k}");}
 }
 #[test]fn coentry_alone_never_discounts_addresses(){
  let db=fixture();db.execute_batch("DELETE FROM native_signer; INSERT INTO coentry VALUES('a','b','m1',1),('a','b','m2',2),('a','b','m2',3);").unwrap();
  let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["coentryWitnesses"],3);assert_eq!(p["scenarioLink"],false);assert_eq!(p["ownershipVerified"],false);
 }
 #[test]fn shared_sources_require_strictly_earlier_slot_and_hubs_are_suppressed(){
  let db=fixture();db.execute_batch("INSERT INTO native_tx VALUES('t',99,8,'h','z',1,0),('later',100,9,'h','y',1,0); INSERT INTO native_link VALUES('t','OBSERVED_SOL_TRANSFER','z','a','1','10'),('t','OBSERVED_SOL_TRANSFER','z','b','2','10'),('later','OBSERVED_SOL_TRANSFER','y','a','1','10'),('later','OBSERVED_SOL_TRANSFER','y','b','2','10');").unwrap();
  let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["sharedPreObservedBuySources"].as_array().unwrap().len(),1);assert_eq!(p["sharedPreObservedBuySources"][0]["source"],"z");assert_eq!(p["scenarioLink"],false);
  for i in 0..65{db.execute("INSERT INTO native_link VALUES('t','OBSERVED_SOL_TRANSFER','z',?1,?2,'1')",params![format!("recipient{i}"),format!("w{i}")]).unwrap();}
  let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["highFanoutSourcesSuppressed"],1);assert_eq!(p["sharedPreObservedBuySources"].as_array().unwrap().len(),0);
 }
 #[test]fn strong_link_requires_multiple_witness_types(){
  let db=fixture();let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["successfulCoSignedTransactions"],1);assert_eq!(p["scenarioLink"],false);
  db.execute("INSERT INTO native_link VALUES('s','OBSERVED_SOL_TRANSFER','b','a','outer:0','10')",[]).unwrap();
  let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["scenarioLink"],true);assert_eq!(p["ownershipVerified"],false);
  db.execute("UPDATE native_tx SET conflict=1 WHERE signature='s'",[]).unwrap();let p=pair(&db,"a","b",None).unwrap();assert_eq!(p["scenarioLink"],false);
 }
}
