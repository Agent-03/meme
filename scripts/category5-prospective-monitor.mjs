#!/usr/bin/env node
// Bounded, read-only observation session. No collector restart or provider requests.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {VERSION,POLICY,observeWindow} from '../mi/wallet-trading-intelligence.mjs';
import {MONITOR_VERSION,compactQuality,nextWindow,summarizeWindow,windowTiming,monitorDelayMs} from '../mi/wallet-prospective-monitor.mjs';
const need=(x,m)=>{if(!x)throw Error(m)};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const int=(v,min,max)=>{const n=Number(v);need(Number.isSafeInteger(n)&&n>=min&&n<=max,'invalid numeric option');return n};
function write(p,o){const b=Buffer.from(JSON.stringify(o)+'\n'),tmp=p+'.tmp';need(!fs.existsSync(p),'immutable output already exists');const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(tmp,p);const dir=fs.openSync(path.dirname(p),'r');try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}return sha(b)}
async function loadIndex(index){
 const bytes=fs.readFileSync(path.join(index,'report.json')),r=JSON.parse(bytes);
 need(r.version===VERSION&&JSON.stringify(r.policy)===JSON.stringify(POLICY),'incompatible quality index');
 const file=path.join(index,'quality.ndjson.gz'),h=createHash('sha256');
 for await(const b of fs.createReadStream(file))h.update(b);
 need(h.digest('hex')===r.qualitySha256,'quality index hash mismatch');
 const input=fs.createReadStream(file),gz=createGunzip(),done=pipeline(input,gz);done.catch(()=>{});const profiles=new Map();
 try{for await(const line of readline.createInterface({input:gz,crlfDelay:Infinity})){const p=JSON.parse(line);need(typeof p.wallet==='string'&&!profiles.has(p.wallet),'duplicate profile');profiles.set(p.wallet,compactQuality(p))}await done}finally{input.destroy();gz.destroy();await done.catch(()=>{})}
 need(profiles.size===r.counts.wallets,'quality count mismatch');return {r,reportHash:sha(bytes),profiles}
}
function query(db,source,baseline,previous,anchor,width,lag){
 db.exec('BEGIN');
 try{
  const checkpoint=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
  need(checkpoint.source===baseline.source&&checkpoint.source===path.join(source,'meme-rust-v1.sqlite')&&Number.isSafeInteger(checkpoint.cursor)&&checkpoint.cursor>=baseline.cursor&&/^[a-f0-9]{64}$/.test(checkpoint.hash),'projection identity mismatch');
  const latestSlot=db.prepare('SELECT max(slot) AS slot FROM trade WHERE receipt_id<=?').get(checkpoint.cursor).slot;
  need(Number.isSafeInteger(latestSlot)&&latestSlot>=baseline.maxSlot,'projection slot regression');
  if(!previous){db.exec('COMMIT');return {checkpoint,latestSlot,observedAtMs:Date.now()}}
  need(checkpoint.cursor>=previous.checkpoint.cursor&&latestSlot>=previous.latestSlot,'projection regressed');
  if(checkpoint.cursor===previous.checkpoint.cursor)need(checkpoint.hash===previous.checkpoint.hash,'checkpoint hash changed at same cursor');
  const w=nextWindow(previous.upper,latestSlot,width,lag);
  if(!w){db.exec('COMMIT');return null}
  const late=db.prepare('SELECT count(*) AS n FROM trade WHERE receipt_id>? AND receipt_id<=? AND slot<=?').get(previous.checkpoint.cursor,checkpoint.cursor,previous.upper).n;
  const lateInside=db.prepare('SELECT count(*) AS n FROM trade WHERE receipt_id>? AND receipt_id<=? AND slot>? AND slot<=?').get(previous.checkpoint.cursor,checkpoint.cursor,anchor.latestSlot,previous.upper).n;
  const q=db.prepare("SELECT t.wallet,t.mint,t.side,t.slot,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,t.receipt_id AS tradeReceipt,e.signature,e.state,e.receipt_id AS eventReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.slot BETWEEN ? AND ? AND t.receipt_id<=?");
  const rows=[];
  for(const x of q.iterate(w.lower,w.upper,checkpoint.cursor)){
   need(rows.length<200000&&x.state==='TRADE'&&x.eventReceipt===x.tradeReceipt&&x.eventSlot===x.slot&&typeof x.signature==='string'&&x.tradeReceipt>anchor.checkpoint.cursor,'invalid prospective row');
   rows.push(x);
  }
  db.exec('COMMIT');return {checkpoint,latestSlot,...w,rows,lateBeforePreviousUpper:late,lateInsidePreviouslySealedWindows:lateInside,observedAtMs:Date.now()};
 }catch(e){db.exec('ROLLBACK');throw e}
}
async function main(){
 const [directory,indexArg,rootArg,widthText='32',windowsText='12',pollText='10',maxPollText='60']=process.argv.slice(2);
 need(directory&&indexArg&&rootArg,'usage: category5-prospective-monitor.mjs DIRECTORY INDEX NEW_ROOT [SLOTS=32] [WINDOWS=12] [POLL_SECONDS=10] [MAX_POLLS=60]');
 const source=fs.realpathSync(directory),index=fs.realpathSync(indexArg),root=path.resolve(rootArg),parent=fs.realpathSync(path.dirname(root));
 const width=int(widthText,16,256),windows=int(windowsText,1,120),pollSeconds=int(pollText,5,120),maxPolls=int(maxPollText,windows,600),lag=16;
 need(!fs.existsSync(root)&&[source,index].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external monitoring directory required');
 const {r,reportHash,profiles}=await loadIndex(index);
 fs.mkdirSync(root,{mode:0o700});const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});
 let anchor,previous,completed=0,polls=0,late=0,events=0,candidates=0,empty=0,priorHash=null,maxProjectionLagSlots=0,lastTiming=null,idlePolls=0,caughtUpWindows=0;
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
  anchor=query(db,source,r.snapshot,null,null,width,lag);
  need(anchor.latestSlot>r.snapshot.maxSlot&&anchor.observedAtMs>=r.createdAtMs,'quality index unavailable before anchor');
  const plan={version:MONITOR_VERSION,scope:'PROSPECTIVE_LOCAL_PROJECTION_OBSERVATIONS',qualityIndex:index,qualityReportSha256:reportHash,qualitySha256:r.qualitySha256,qualityCreatedAtMs:r.createdAtMs,anchor,width,lag,windows,pollSeconds,maxPolls,scheduling:'DRAIN_ELIGIBLE_WINDOWS_BEFORE_IDLE_SLEEP',knownProfiles:profiles.size,coverageComplete:false,executionReady:false};
  priorHash=write(path.join(root,'plan.json'),plan);
  console.log(JSON.stringify({plan:root,anchor,knownProfiles:profiles.size,width,lag,maxPolls},null,2));
  previous={...anchor,upper:anchor.latestSlot};
  while(completed<windows&&polls<maxPolls){
   polls++;
   const q=query(db,source,r.snapshot,previous,anchor,width,lag);
   if(q){
    const {rows,...metadata}=q,observed=observeWindow(rows,profiles,{lower:q.lower,upper:q.upper}),summary=summarizeWindow(observed,profiles),active=new Set(rows.map(x=>x.wallet)),known=[...active].filter(w=>profiles.has(w)).length;
    const timing=windowTiming(q.upper,q.latestSlot,width,lag);lastTiming=timing;maxProjectionLagSlots=Math.max(maxProjectionLagSlots,timing.projectionLagSlots);caughtUpWindows+=Number(timing.caughtUpAtRead);
    const record={version:MONITOR_VERSION,sequence:completed+1,previousArtifactSha256:priorHash,qualityReportSha256:reportHash,...metadata,...timing,activeAddresses:active.size,knownAddresses:known,unknownAddresses:active.size-known,rawFlows:observed.rawFlows,...summary,coverageComplete:false,statisticalEdgeVerified:false,executionReady:false};
    priorHash=write(path.join(root,'window-'+String(++completed).padStart(4,'0')+'.json'),record);
    events+=summary.events;candidates+=summary.convergenceCandidates;empty+=Number(!rows.length);late+=q.lateInsidePreviouslySealedWindows;previous={...metadata};
    console.log(JSON.stringify({window:completed,lower:q.lower,upper:q.upper,latestSlot:q.latestSlot,...timing,events:summary.events,knownAddresses:known,unknownAddresses:active.size-known,convergenceCandidates:summary.convergenceCandidates,nativeNegativeConvergenceCandidates:summary.nativeNegativeConvergenceCandidates,mixedFlowConvergenceCandidates:summary.mixedFlowConvergenceCandidates,lateInsidePreviouslySealedWindows:q.lateInsidePreviouslySealedWindows,artifactSha256:priorHash}));
   }else{idlePolls++;if(idlePolls%6===0)console.log(JSON.stringify({polls,completed,idlePolls,status:'WAITING_FOR_NEW_SLOT_WINDOW'}))}
   // Drain all eligible windows at a bounded yield cadence. A successful
   // window never incurs the full idle polling interval.
   if(completed<windows&&polls<maxPolls)await sleep(monitorDelayMs(q!==null,pollSeconds));
  }
  const report={version:MONITOR_VERSION,scope:'BOUNDED_PROSPECTIVE_LOCAL_PROJECTION_SESSION',anchor,completedWindows:completed,requestedWindows:windows,polls,idlePolls,caughtUpWindows,maxProjectionLagSlots,lastTiming,events,convergenceObservations:candidates,emptyWindows:empty,lateRowsDetectedInsideSealedWindows:late,lastArtifactSha256:priorHash,qualityReportSha256:reportHash,status:completed===windows?'SESSION_WINDOW_TARGET_REACHED':'POLL_BUDGET_EXHAUSTED',coverageComplete:false,independentOwnershipVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,executionReady:false,rpcRequests:0,limitations:['Fixed nonoverlapping slot windows anchored after quality index load; 16-slot lag is a research default, not finality. Catch-up lag is measured against the canonical projection, not the network head. The observer drains eligible windows before sleeping.','Late canonical arrivals are counted, not silently revised; no market coverage claim. A late row after the last checkpoint is not yet measured.','All token groups and candidate members retained; counts across windows are observations, not distinct token totals. Gross quality and conditional native context remain separate.','Bounded session uses one frozen index; no automatic refresh, perpetual production integration, or price-return study.']};
  write(path.join(root,'report.json'),report);console.log(JSON.stringify(report,null,2));
 }finally{db.close()}
}
try{await main()}catch(e){console.error(e.stack??e);process.exitCode=1}
