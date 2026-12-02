#!/usr/bin/env node
// Read-only pilot-specific qualification; never changes the original baseline.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {nativeRecord,need,nativeProfile} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
const [dir,baseline,out,anchorText,statusFile]=process.argv.slice(2);
need(dir&&baseline&&out&&anchorText&&statusFile,'usage: node scripts/category5-pilot-audit.mjs DIRECTORY BASELINE NEW_REPORT BEFORE_PILOT_CURSOR STATUS_JSON');
const source=fs.realpathSync(dir),base=fs.realpathSync(baseline),dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));
need(parent!==source&&!parent.startsWith(source+path.sep)&&parent!==base&&!parent.startsWith(base+path.sep)&&!fs.existsSync(dest),'new external report required');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const report=read(path.join(base,'report.json')),cohortBytes=fs.readFileSync(path.join(base,'cohort.json')),cohort=JSON.parse(cohortBytes);
need(report.version==='RUST-CATEGORY5-STREAM-2'&&report.integrity?.profileRawFlowsExact&&report.artifactSha256?.['cohort.json']===sha(cohortBytes),'frozen cohort hash mismatch');
need(cohort.cursor===report.snapshot.cursor&&cohort.checkpointHash===report.snapshot.checkpointHash&&cohort.wallets.length===64,'cohort identity mismatch');
const wallets=new Set(cohort.wallets.map(w=>w.wallet));need(wallets.size===64,'duplicate cohort wallet');
const status=read(statusFile),after=Number(anchorText);
const ints=['walletTargetQueued','walletTargetRequests','walletTargetSuccess','walletTargetErrors','walletTargetMaxRequests','walletTargetPerMinute'];
need(ints.every(k=>Number.isSafeInteger(status[k])&&status[k]>=0)&&status.walletTargetCount===64&&status.walletTargetMaxRequests<=1000&&status.walletTargetMaxRequests>0&&status.walletTargetQueued<=status.walletTargetMaxRequests&&status.walletTargetRequests<=status.walletTargetQueued&&status.walletTargetSuccess+status.walletTargetErrors<=status.walletTargetRequests,'invalid pilot counters');
need(status.mode==='LOGS'&&status.collectionReady===true&&status.pipelineFailed===false,'healthy logs session required');
const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});
let cutoff;const targets=new Map();
const id=(sig,slot)=>JSON.stringify([sig,slot]);
try{
 db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
 cutoff=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
 need(cutoff.source===report.snapshot.source&&Number.isSafeInteger(after)&&after>=cohort.cursor&&cutoff.cursor>after&&cutoff.cursor-after<=5000000,'invalid bounded pilot range; use a verified closer pre-pilot anchor');
 const q=db.prepare(`SELECT t.wallet,t.mint,t.side,t.slot,t.receipt_id AS receiptId,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,e.signature,e.program,json_extract(e.body,'$.payload') AS payload,e.state,e.receipt_id AS eventReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.receipt_id>? AND t.receipt_id<=? AND t.wallet IN (${[...wallets].map(()=>'?').join(',')})`);
 let n=0;
 for(const row of q.iterate(after,cutoff.cursor,...wallets)){
  need(++n<=500000,'cohort row limit exceeded; no partial report');
  need(row.state==='TRADE'&&row.receiptId===row.eventReceipt&&row.slot===row.eventSlot&&typeof row.payload==='string'&&typeof row.signature==='string','canonical linkage mismatch');
  const k=id(row.signature,row.slot);if(!targets.has(k))targets.set(k,[]);targets.get(k).push(row);
 }
 db.exec('COMMIT');
}finally{db.close()}
const bin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../target/release/meme-wallet-native-audit');
const child=spawn(bin,[source,String(after),String(cutoff.cursor),cutoff.hash,'--pilot'],{stdio:['ignore','pipe','inherit']});
const done=new Promise(resolve=>{child.once('error',error=>resolve({error}));child.once('close',(code,signal)=>resolve({code,signal}));});
let header,footer,session=null,markers=[],native=0,refused=0,sessionKinds={},sessionRefused=0,targetReceipts=[],otherReceipts=0,seen=new Map(),conflicts=new Set(),records=[];
const add=(o,k,n=1)=>{o[k]=(o[k]??0)+n};
const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
try{
 for await(const line of readline.createInterface({input:child.stdout,crlfDelay:Infinity})){
  const r=JSON.parse(line);need(!footer,'data after footer');
  if(r.type==='header'){need(!header&&r.after===after&&r.through===cutoff.cursor&&r.hash===cutoff.hash,'archive header mismatch');header=r;continue}
  need(header,'missing header');
  if(r.type==='end'){footer=r;continue}
  if(r.type==='marker'){
   markers.push(r);need(markers.length<=10000,'marker limit');
   if(r.kind==='rust_collection_started'){session=r;sessionKinds={};sessionRefused=0;targetReceipts=[];otherReceipts=0;seen=new Map();conflicts=new Set();records=[]}
   if(r.kind==='rust_collection_stopped')session=null;
   continue;
  }
  if(r.type==='refused'){refused++;if(session&&r.recoveryKind==='wallet_targeted')sessionRefused++;continue}
  need(r.type==='transaction','unexpected archive record');native++;
  if(!session)continue;
  add(sessionKinds,r.recoveryKind);
  const targeted=r.recoveryKind==='wallet_targeted',k=id(r.signature,r.slot);
  const observed=(targets.get(k)??[]).filter(x=>x.receiptId>session.receiptId);
  if(targeted){need(targetReceipts.length<1000,'target receipt budget exceeded');targetReceipts.push({receiptId:r.receiptId,receiptHash:r.receiptHash,signature:r.signature,slot:r.slot,cohortTradeRows:observed.length});}
  else otherReceipts++;
  if(!observed.length)continue;
  const hash=sha(JSON.stringify(ordered(r.transaction)));
  if(seen.has(k)&&seen.get(k)!==hash)conflicts.add(k);
  if(!seen.has(k))seen.set(k,hash);
  // Independent strata: existing sampled label includes exceptional recovery.
  const lane=targeted?'wallet_targeted':r.recoveryKind==='sampled'?'sampled_or_exceptional':r.recoveryKind;
  let decoded;try{decoded=decodeTransactionEvents(r.transaction)}catch{decoded=null}
  for(const wallet of new Set(observed.map(x=>x.wallet))){
   let evidence;try{evidence=decoded?nativeRecord(r.transaction,wallet,r.signature,r.slot,observed.filter(x=>x.wallet===wallet),decoded):{wallet,status:'DERIVATION_ERROR'}}catch{evidence={wallet,status:'DERIVATION_ERROR'}}
   records.push({k,lane,wallet,signature:r.signature,slot:r.slot,receiptId:r.receiptId,receiptHash:r.receiptHash,evidence});need(records.length<=100000,'derived record budget exceeded');
  }
 }
 const result=await done;need(result.code===0&&footer&&footer.receiptsScanned===cutoff.cursor-after&&footer.hash===cutoff.hash&&footer.native===native&&footer.refused===refused,'archive scan incomplete');
}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await done}
need(session&&session.reason==='LOGS','active logs session start not found; use earlier pre-pilot anchor');
need(markers.some(m=>m.kind==='rust_subscription_active'&&m.receiptId>session.receiptId),'session activation not retained');
const byLane={},dedup=new Set(),targetWitnesses=[],profiles=new Map();
for(const r of records){
 const key=JSON.stringify([r.k,r.lane,r.wallet]);if(dedup.has(key))continue;dedup.add(key);
 const x=byLane[r.lane]??={participants:0,statuses:{},reasons:{},direct:0,mediated:0,usdc:0,conflicts:0};x.participants++;
 if(conflicts.has(r.k)){x.conflicts++;add(x.statuses,'CONFLICTING_NATIVE_RECEIPTS');continue}
 const e=r.evidence;add(x.statuses,e.status);if(e.qualificationReason)add(x.reasons,e.qualificationReason);
 x.direct+=Number(e.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE'&&e.canonicalEventBound===true);
 x.mediated+=Number(e.mediated?.qualified===true&&e.canonicalEventBound===true);
 x.usdc+=Number(!!e.usdcAccountFlow);
 if(r.lane==='wallet_targeted'){
  targetWitnesses.push({wallet:r.wallet,signature:r.signature,slot:r.slot,receiptId:r.receiptId,receiptHash:r.receiptHash,status:e.status,reason:e.qualificationReason??null,canonicalEventBound:e.canonicalEventBound===true,trade:e.trade??null,usdcAccountFlow:e.usdcAccountFlow??null});
  if(!profiles.has(r.wallet))profiles.set(r.wallet,[]);profiles.get(r.wallet).push({...e,wallet:r.wallet,signature:r.signature,slot:r.slot});
 }
}
let cohortTrades=0,cohortParticipants=0;
for(const rows of targets.values()){const inside=rows.filter(x=>x.receiptId>session.receiptId);cohortTrades+=inside.length;cohortParticipants+=new Set(inside.map(x=>x.wallet)).size;}
// Do not bridge known missing canonical transactions in sparse targeted FIFO.
for(const [wallet,rows] of profiles){
 const present=new Set(rows.map(r=>id(r.signature,r.slot)));
 for(const [k,observed] of targets){
  if(present.has(k))continue;
  const row=observed.find(r=>r.wallet===wallet&&r.receiptId>session.receiptId);
  if(row)rows.push({wallet,signature:row.signature,slot:row.slot,status:'MISSING_TRANSACTION'});
 }
}
const successfulUnique=new Set(targetReceipts.map(r=>id(r.signature,r.slot))).size;
const completed=status.walletTargetQueued===status.walletTargetMaxRequests&&status.walletTargetRequests===status.walletTargetQueued&&status.walletTargetSuccess+status.walletTargetErrors===status.walletTargetRequests;
const checks={pilotCountersComplete:completed,allReportedSuccessesDurablyObserved:targetReceipts.length===status.walletTargetSuccess&&successfulUnique===targetReceipts.length,zeroTargetRefusals:sessionRefused===0,allTargetReceiptsMatchCohort:targetReceipts.length>0&&targetReceipts.every(r=>r.cohortTradeRows>0),zeroTargetConflicts:(byLane.wallet_targeted?.conflicts??0)===0,zeroTargetDerivationErrors:(byLane.wallet_targeted?.statuses?.DERIVATION_ERROR??0)===0};
const result={version:'CATEGORY5-PILOT-AUDIT-1',baseline:base,cohortSha256:sha(cohortBytes),window:{after,through:cutoff.cursor,hash:cutoff.hash},session,markers:markers.filter(m=>m.receiptId>=session.receiptId),archive:footer,counters:Object.fromEntries(ints.concat('walletTargetCount','rpcRateLimited','walletTargetBudgetSkips').map(k=>[k,status[k]])),cohortTrades,cohortParticipants,sessionKinds,otherReceipts,targetReceipts,sessionRefused,byLane,targetWitnesses,conditionalWalletProfiles:[...profiles].map(([wallet,rows])=>({wallet,profile:nativeProfile(rows)})),checks,pilotQualified:Object.values(checks).every(Boolean),coverageComplete:false,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,rpcRequests:0,limitations:['Only retained canonical cohort participants after the last archived start marker are considered. Status counters are separately sampled, so incomplete projection or in-flight writes can cause provisional count mismatch.','Sampled receipts include exceptional recovery; these are not an unbiased random sample. Targeted admissions are rate-capped and nonrandom.','Confirmed receipts are not finalized address history. Conditional profiles do not establish complete inventory or lifetime profitability.']};
fs.writeFileSync(dest,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({...result,targetReceipts:targetReceipts.length,targetWitnesses:targetWitnesses.length,conditionalWalletProfiles:profiles.size},null,2));
