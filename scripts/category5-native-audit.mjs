#!/usr/bin/env node
// New independent native qualification: does not alter the frozen v2 baseline.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {nativeRecord,need} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
const [dir,baseline,out,spanText='500000']=process.argv.slice(2);
need(dir&&baseline&&out,'usage: node scripts/category5-native-audit.mjs DIRECTORY BASELINE NEW_REPORT [SPAN]');
const span=Number(spanText);
need(Number.isSafeInteger(span)&&span>=1&&span<=500000,'invalid receipt span');
const source=fs.realpathSync(dir),base=fs.realpathSync(baseline),dest=path.resolve(out);
const parent=fs.realpathSync(path.dirname(dest));
need(parent!==source&&!parent.startsWith(source+path.sep)&&parent!==base&&!parent.startsWith(base+path.sep),'report outside source and baseline required');
need(!fs.existsSync(dest),'new report required');
const report=JSON.parse(fs.readFileSync(path.join(base,'report.json'),'utf8'));
need(report.version==='RUST-CATEGORY5-STREAM-2'&&report.integrity?.profileRawFlowsExact,'verified v2 baseline required');
const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});
const target=new Map();let anchor,after,tradeCount=0;
try{
 db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
 anchor=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
 need(anchor.source===report.snapshot.source&&anchor.cursor>report.snapshot.cursor,'new observations from original source required');
 after=Math.max(report.snapshot.cursor,anchor.cursor-span);
 const q=db.prepare(`SELECT t.wallet,t.mint,t.side,t.slot,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,e.signature,e.program,json_extract(e.body,'$.payload') AS payload FROM trade t JOIN event e ON e.key=t.key WHERE t.receipt_id>? AND t.receipt_id<=? AND e.state='TRADE' AND e.receipt_id=t.receipt_id AND e.slot=t.slot`);
 const expected=db.prepare('SELECT count(*) AS n FROM trade WHERE receipt_id>? AND receipt_id<=?').get(after,anchor.cursor).n;
 need(expected>0&&expected<=250000,'canonical window empty or exceeds explicit target budget');
 for(const row of q.iterate(after,anchor.cursor)){
  need(typeof row.payload==='string'&&typeof row.signature==='string','canonical payload missing');
  const k=JSON.stringify([row.signature,row.slot]);let g=target.get(k);if(!g){g=new Map();target.set(k,g)}
  if(!g.has(row.wallet))g.set(row.wallet,[]);
  g.get(row.wallet).push(row);tradeCount++;
 }
 need(tradeCount===expected,'canonical linkage mismatch');db.exec('COMMIT');
}finally{db.close()}
const bin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../target/release/meme-wallet-native-audit');
const child=spawn(bin,[source,String(after),String(anchor.cursor),anchor.hash],{stdio:['ignore','pipe','inherit']});
const done=new Promise(resolve=>{child.once('error',error=>resolve({error}));child.once('close',(code,signal)=>resolve({code,signal}));});
const seen=new Map(),conflicts=new Set(),statuses={},reasons={},examples={},nativeKinds={};let header,footer,native=0,refused=0;
const add=(o,k)=>{o[k]=(o[k]??0)+1};
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
try{
 for await(const line of readline.createInterface({input:child.stdout,crlfDelay:Infinity})){
  const r=JSON.parse(line);need(!footer,'data after footer');
  if(r.type==='header'){need(!header&&r.after===after&&r.through===anchor.cursor&&r.hash===anchor.hash,'archive header mismatch');header=r;continue}
  need(header,'missing archive header');
  if(r.type==='end'){footer=r;continue}
  if(r.type==='refused'){refused++;continue}
  need(r.type==='transaction','unexpected archive record');native++;
  const k=JSON.stringify([r.signature,r.slot]);if(!target.has(k))continue;
  const hash=digest(r.transaction);
  if(seen.has(k)){if(seen.get(k).hash!==hash)conflicts.add(k);continue}
  // Store only derived records, never duplicate the raw archive.
  const records=[];
  try{
   const decoded=decodeTransactionEvents(r.transaction);
   for(const [wallet,rows] of target.get(k)){
    try{records.push(nativeRecord(r.transaction,wallet,r.signature,r.slot,rows,decoded))}
    catch{records.push({wallet,status:'DERIVATION_ERROR'})}
   }
  }catch{for(const wallet of target.get(k).keys())records.push({wallet,status:'DERIVATION_ERROR'})}
  seen.set(k,{hash,kind:r.kind,receiptId:r.receiptId,receiptHash:r.receiptHash,records});
 }
 const result=await done;need(result.code===0&&footer&&footer.receiptsScanned===anchor.cursor-after&&footer.hash===anchor.hash&&footer.native===native&&footer.refused===refused,'archive scan incomplete');
}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await done}
let participants=0,matched=0,direct=0,mediated=0,usdc=0,truncated=0,partial=0,errors=0,conflictParticipants=0;
for(const [k,wallets] of target){
 participants+=wallets.size;
 const entry=seen.get(k);
 if(!entry){statuses.MISSING_TRANSACTION=(statuses.MISSING_TRANSACTION??0)+wallets.size;continue}
 if(conflicts.has(k)){conflictParticipants+=wallets.size;statuses.CONFLICTING_NATIVE_RECEIPTS=(statuses.CONFLICTING_NATIVE_RECEIPTS??0)+wallets.size;continue}
 matched+=wallets.size;add(nativeKinds,entry.kind);
 for(const r of entry.records){
  add(statuses,r.status);if(r.qualificationReason)add(reasons,r.qualificationReason);
  truncated+=Number(r.decoder?.truncated===true);partial+=Number(r.balance?.tokenEvidencePartial===true);errors+=Number(r.status==='DERIVATION_ERROR');
  direct+=Number(r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE'&&r.canonicalEventBound===true);
  mediated+=Number(r.mediated?.qualified===true&&r.canonicalEventBound===true);
  usdc+=Number(!!r.usdcAccountFlow);
  const label=r.qualificationReason??r.status;
  if(Object.keys(examples).length<32&&!Object.hasOwn(examples,label))examples[label]={wallet:r.wallet,signature:r.signature,receiptId:entry.receiptId,receiptHash:entry.receiptHash,status:r.status,decoder:r.decoder};
 }
}
need(Object.values(statuses).reduce((a,b)=>a+b,0)===participants,'participant partition mismatch');
const result={version:'CATEGORY5-NATIVE-AUDIT-1',baseline:base,baselineCursor:report.snapshot.cursor,window:{after,through:anchor.cursor,hash:anchor.hash},archive:footer,canonical:{trades:tradeCount,signatureSlotPairs:target.size,participants,matched,missing:statuses.MISSING_TRANSACTION??0,conflictParticipants,coverage:matched/participants},nativeKinds,statuses,reasons,qualification:{direct,mediated,usdc,truncated,partial,errors},examples,coverageComplete:false,inventoryVerified:false,netProfitVerified:false,category5Green:false,rpcRequests:0};
fs.writeFileSync(dest,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify(result,null,2));
