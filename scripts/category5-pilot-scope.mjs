#!/usr/bin/env node
// Reconcile explicitly unsupported quote exclusions without changing the original pilot.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
import {need} from '../mi/category5-wallet.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const key=(s,slot)=>JSON.stringify([s,slot]);
function bind(row,receipt,decoded,wallets,sessionStart,cutoff){
 if(row.signature!==receipt.signature||row.slot!==receipt.slot||row.receiptId<=sessionStart||row.receiptId>cutoff||row.receiptId>=receipt.receiptId||row.state!=='UNSUPPORTED_QUOTE'||row.dependency!==null||row.tradeKey!==null||!wallets.has(row.wallet)||decoded.failedInvocation)return false;
 if(!((row.program==='pumpfun'&&row.name==='TradeEvent')||(row.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(row.name))))return false;
 if(typeof row.payload!=='string'||!/^[0-9a-f]+$/.test(row.payload))return false;
 return decoded.events.filter(e=>e.program===row.program&&e.name===row.name&&e.payload===row.payload&&e.fields?.user===row.wallet).length===1;
}
function selfTest(){
 const receipt={signature:'sig',slot:12,receiptId:30};
 const row={signature:'sig',slot:12,receiptId:20,state:'UNSUPPORTED_QUOTE',dependency:null,tradeKey:null,wallet:'w',program:'pumpswap',name:'BuyEvent',payload:'ab'};
 const event={program:'pumpswap',name:'BuyEvent',payload:'ab',fields:{user:'w'}};
 const decoded={events:[event],failedInvocation:false},wallets=new Set(['w']);
 assert(bind(row,receipt,decoded,wallets,10,40));
 for(const change of [{slot:13},{wallet:'other'},{state:'PENDING'},{tradeKey:'trade'},{receiptId:10},{receiptId:30},{payload:'ac'}])assert(!bind({...row,...change},receipt,decoded,wallets,10,40));
 assert(!bind(row,receipt,{events:[event,event]},wallets,10,40));
 assert(!bind(row,receipt,{...decoded,failedInvocation:true},wallets,10,40));
 console.log('Scope reconciliation self-tests passed');
}
function main(){
 const [dir,pilotFile,out]=process.argv.slice(2);
 need(dir&&pilotFile&&out,'usage: node scripts/category5-pilot-scope.mjs DIRECTORY ORIGINAL_PILOT_REPORT NEW_REPORT');
 const source=fs.realpathSync(dir),original=fs.realpathSync(pilotFile),bytes=fs.readFileSync(original),r=JSON.parse(bytes);
 const base=fs.realpathSync(r.baseline),dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));
 need(parent!==source&&!parent.startsWith(source+path.sep)&&parent!==base&&!parent.startsWith(base+path.sep)&&!fs.existsSync(dest),'new external report required');
 const cohortBytes=fs.readFileSync(path.join(base,'cohort.json')),cohort=JSON.parse(cohortBytes),baseline=JSON.parse(fs.readFileSync(path.join(base,'report.json'),'utf8'));
 need(r.version==='CATEGORY5-PILOT-AUDIT-1'&&baseline.version==='RUST-CATEGORY5-STREAM-2'&&baseline.integrity?.profileRawFlowsExact&&sha(cohortBytes)===r.cohortSha256&&sha(cohortBytes)===baseline.artifactSha256?.['cohort.json'],'baseline or cohort mismatch');
 const wallets=new Set(cohort.wallets.map(w=>w.wallet));
 need(wallets.size===64&&cohort.cursor===baseline.snapshot.cursor&&cohort.checkpointHash===baseline.snapshot.checkpointHash,'cohort identity mismatch');
 const required=['pilotCountersComplete','allReportedSuccessesDurablyObserved','zeroTargetRefusals','zeroTargetConflicts','zeroTargetDerivationErrors'];
 need(required.every(k=>r.checks?.[k]===true)&&r.checks.allTargetReceiptsMatchCohort===false&&r.pilotQualified===false,'expected completed pilot with only strict cohort-trade mismatch');
 need(r.archive.hash===r.window.hash&&r.archive.receiptsScanned===r.window.through-r.window.after&&r.session.receiptId>r.window.after&&r.session.receiptId<r.window.through,'original audit bounds invalid');
 need(r.counters.walletTargetQueued===r.counters.walletTargetMaxRequests&&r.counters.walletTargetRequests===r.counters.walletTargetQueued&&r.counters.walletTargetSuccess+r.counters.walletTargetErrors===r.counters.walletTargetRequests,'incomplete counters');
 const targets=r.targetReceipts;
 need(Array.isArray(targets)&&targets.length===r.counters.walletTargetSuccess&&new Set(targets.map(x=>key(x.signature,x.slot))).size===targets.length&&new Set(targets.map(x=>x.receiptId)).size===targets.length&&targets.every(x=>Number.isSafeInteger(x.receiptId)&&x.receiptId>r.session.receiptId&&x.receiptId<=r.window.through&&Number.isSafeInteger(x.slot)&&typeof x.signature==='string'&&/^[a-f0-9]{64}$/.test(x.receiptHash)&&Number.isSafeInteger(x.cohortTradeRows)&&x.cohortTradeRows>=0),'target receipt integrity mismatch');
 const missing=targets.filter(x=>x.cohortTradeRows===0);
 need(missing.length>0&&missing.length<=32,'unmatched receipt budget exceeded');
 const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});
 let rows,checkpoint;
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
  checkpoint=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
  need(checkpoint.source===baseline.snapshot.source&&checkpoint.cursor>=r.window.through,'source or cutoff mismatch');
  rows=db.prepare(`SELECT e.key AS eventKey,e.signature,e.slot,e.receipt_id AS receiptId,e.program,e.name,e.state,e.dependency,json_extract(e.body,'$.fields.user') AS wallet,json_extract(e.body,'$.payload') AS payload,t.key AS tradeKey FROM event e LEFT JOIN trade t ON t.key=e.key WHERE e.state='UNSUPPORTED_QUOTE' AND e.receipt_id>? AND e.receipt_id<=? AND e.signature IN (${missing.map(()=>'?').join(',')}) LIMIT 1001`).all(r.session.receiptId,r.window.through,...missing.map(x=>x.signature));
  need(rows.length<=1000,'unsupported event row budget exceeded');
  db.exec('COMMIT');
 }finally{db.close()}
 const bin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../target/release/meme-wallet-native-audit');
 const witnesses=[],unexplained=[];
 for(const receipt of missing){
  const p=spawnSync(bin,[source,String(receipt.receiptId-1),String(receipt.receiptId),receipt.receiptHash,'--pilot'],{encoding:'utf8',maxBuffer:32*1024*1024,timeout:60000});
  need(!p.error&&p.status===0,'archive targeted receipt reread failed: '+(p.error?.message??p.stderr??p.status));
  const [header,record,footer,...extra]=p.stdout.trim().split('\n').map(x=>JSON.parse(x));
  need(!extra.length&&header?.type==='header'&&header.after===receipt.receiptId-1&&header.through===receipt.receiptId&&header.hash===receipt.receiptHash&&record?.type==='transaction'&&record.kind==='transaction_detail'&&record.recoveryKind==='wallet_targeted'&&record.receiptId===receipt.receiptId&&record.receiptHash===receipt.receiptHash&&record.signature===receipt.signature&&record.slot===receipt.slot&&record.transaction?.meta?.err===null&&footer?.type==='end'&&footer.hash===receipt.receiptHash&&footer.receiptsScanned===1&&footer.native===1&&footer.refused===0,'exact archive witness mismatch');
  const decoded=decodeTransactionEvents(record.transaction);
  const matched=rows.filter(row=>bind(row,receipt,decoded,wallets,r.session.receiptId,r.window.through));
  if(!matched.length){unexplained.push(receipt);continue}
  witnesses.push({receiptId:receipt.receiptId,receiptHash:receipt.receiptHash,signature:receipt.signature,slot:receipt.slot,classification:'OBSERVED_COHORT_UNSUPPORTED_QUOTE',events:matched.map(({payload,...row})=>({...row,payloadSha256:sha(Buffer.from(payload,'hex'))})),accountingEligible:false});
 }
 const supported=targets.length-missing.length;
 const acquisitionScopeQualified=required.every(k=>r.checks[k])&&unexplained.length===0&&supported+witnesses.length===targets.length;
 const result={version:'CATEGORY5-PILOT-SCOPE-1',originalReport:original,originalReportSha256:sha(bytes),cohortSha256:r.cohortSha256,window:r.window,projectionReadCheckpoint:checkpoint,originalChecks:r.checks,originalPilotQualified:r.pilotQualified,successfulTargetReceipts:targets.length,supportedCanonicalTradeMatches:supported,verifiedUnsupportedQuoteExclusions:witnesses.length,unexplainedTargetReceipts:unexplained.length,witnesses,unexplained,acquisitionScopeQualified,strictCanonicalTradeCoverageComplete:false,coverageComplete:false,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,rpcRequests:0,limitations:['Original full pilot report and failed strict canonical gate are preserved. Scope qualification is a separate acquisition attribution check, not retroactive full pilot acceptance.','Unsupported state is checked in the current read-only projection, with original event receipt IDs bounded by the original cutoff and exact native payload proof; this is not a historical projection snapshot.','No unsupported quote event is added to the supported ledger or valued. No claim of complete chain coverage or continuity.']};
 fs.writeFileSync(dest,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(JSON.stringify(result,null,2));
}
if(process.argv[2]==='--self-test')selfTest();else main();
