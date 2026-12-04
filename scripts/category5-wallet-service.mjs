#!/usr/bin/env node
// Durable incremental wallet sidecar. The canonical projection is read-only.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {VERSION,POLICY,observeWindow} from '../mi/wallet-trading-intelligence.mjs';
import {compactQuality,nextWindow,summarizeWindow,windowTiming,monitorDelayMs} from '../mi/wallet-prospective-monitor.mjs';
import {SERVICE_VERSION,groupKey,seedWallet,buildGroupPatch,applyPatches,activationAllowed,validateJournalRecord} from '../mi/wallet-incremental.mjs';
const need=(ok,msg)=>{if(!ok)throw Error(msg)};
const sha=b=>createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const int=(v,min,max)=>{const n=Number(v);need(Number.isSafeInteger(n)&&n>=min&&n<=max,'invalid numeric option');return n};
const MAX_RECORD_BYTES=64*1024*1024,MAX_JOURNAL_BYTES=2*1024**3,MAX_RECORDS=100000;
const fileName=i=>'record-'+String(i).padStart(8,'0')+'.json';
function durable(p,o){
 const b=Buffer.from(JSON.stringify(o)+'\n');need(b.length<=MAX_RECORD_BYTES,'artifact exceeds bounded write budget');
 const tmp=p+'.tmp-'+process.pid+'-'+Date.now(),fd=fs.openSync(tmp,'wx',0o600);
 try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 try{fs.linkSync(tmp,p);const dir=fs.openSync(path.dirname(p),'r');try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}}finally{fs.unlinkSync(tmp)}
 return {hash:sha(b),bytes:b.length};
}
async function fileHash(p){const h=createHash('sha256');for await(const b of fs.createReadStream(p))h.update(b);return h.digest('hex')}
async function* lines(p){
 const input=fs.createReadStream(p),gz=createGunzip(),done=pipeline(input,gz);done.catch(()=>{});
 try{for await(const l of readline.createInterface({input:gz,crlfDelay:Infinity}))yield JSON.parse(l);await done}finally{input.destroy();gz.destroy();await done.catch(()=>{})}
}
async function seed(index){
 const bytes=fs.readFileSync(path.join(index,'report.json')),r=JSON.parse(bytes),base=fs.realpathSync(r.baseline),bbytes=fs.readFileSync(path.join(base,'report.json')),b=JSON.parse(bbytes);
 need(r.version===VERSION&&JSON.stringify(r.policy)===JSON.stringify(POLICY)&&sha(bbytes)===r.baselineReportSha256&&b.integrity?.canonicalPopulationExact&&b.integrity?.profileRawFlowsExact&&JSON.stringify(r.snapshot)===JSON.stringify(b.snapshot),'invalid seed ancestry');
 const qp=path.join(index,'quality.ndjson.gz'),pp=path.join(base,'wallet-profiles.ndjson.gz');
 need(await fileHash(qp)===r.qualitySha256&&await fileHash(pp)===r.baselineProfileSha256&&r.baselineProfileSha256===b.artifactSha256['wallet-profiles.ndjson.gz'],'seed artifact hash mismatch');
 const states=new Map(),active=new Map(),qs=lines(qp)[Symbol.asyncIterator]();let n=0,events=0;
 try{for await(const p of lines(pp)){const x=await qs.next();need(!x.done&&!states.has(p.wallet),'seed population mismatch');const q=x.value;states.set(p.wallet,seedWallet(p,q,r.snapshot.canonicalRowid));active.set(p.wallet,compactQuality(q));events+=p.observations;if(++n%100000===0)console.error('seed wallets:',n)}need((await qs.next()).done,'extra quality rows')}finally{await qs.return()}
 need(n===r.counts.wallets&&events===r.counts.observations&&events===r.snapshot.canonicalRows,'seed count mismatch');
 return {r,reportHash:sha(bytes),states,active,events};
}
function openDb(source){const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000');const id=db.prepare('PRAGMA application_id').get().application_id,v=db.prepare('PRAGMA user_version').get().user_version;need(id===1297241397&&[5,6].includes(v),'foreign projection schema');return db}
function tx(db,f){db.exec('BEGIN');try{const v=f();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}
// Per-connection slot high-water cache: scan only newly inserted rowids after the first anchor.
const headCache=new WeakMap();
function anchor(db,source,r){
 const checkpoint=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
 need(checkpoint.source===r.snapshot.source&&checkpoint.source===path.join(source,'meme-rust-v1.sqlite')&&Number.isSafeInteger(checkpoint.cursor)&&checkpoint.cursor>=r.snapshot.cursor&&/^[a-f0-9]{64}$/.test(checkpoint.hash),'source mismatch');
 if(checkpoint.cursor===r.snapshot.cursor)need(checkpoint.hash===r.snapshot.checkpointHash,'seed checkpoint mismatch');
 const rowid=db.prepare('SELECT max(rowid) AS rowid FROM trade').get().rowid,old=headCache.get(db);
 need(Number.isSafeInteger(rowid)&&rowid>=r.snapshot.canonicalRowid&&(!old||rowid>=old.rowid&&checkpoint.cursor>=old.cursor),'projection regressed');
 if(old&&checkpoint.cursor===old.cursor)need(checkpoint.hash===old.hash,'same-cursor hash mismatch');
 const fresh=old?db.prepare('SELECT max(slot) AS slot FROM trade WHERE rowid>? AND rowid<=?').get(old.rowid,rowid).slot:db.prepare('SELECT max(slot) AS slot FROM trade').get().slot;
 const slot=old?Math.max(old.slot,fresh??0):fresh;need(Number.isSafeInteger(slot)&&slot>=r.snapshot.maxSlot,'slot high water unavailable');
 headCache.set(db,{rowid,slot,cursor:checkpoint.cursor,hash:checkpoint.hash});
 return {checkpoint,latestSlot:slot,latestRowid:rowid,observedAtMs:Date.now()};
}
const cols="t.rowid,t.wallet,t.mint,t.side,t.slot,t.chain_at AS chainAt,t.received AS receivedAt,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,t.receipt_id AS receiptId,e.signature,e.state,e.receipt_id AS eventReceipt,e.slot AS eventSlot,e.chain_at AS eventChainAt,e.received AS eventReceivedAt";
const linked=x=>x.state==='TRADE'&&x.eventReceipt===x.receiptId&&x.eventSlot===x.slot&&x.eventChainAt===x.chainAt&&x.eventReceivedAt===x.receivedAt&&typeof x.signature==='string';
function delta(db,source,s,limit,target=null){
 return tx(db,()=>{
  const a=anchor(db,source,s.r);need(a.latestRowid>=s.rowid&&a.checkpoint.cursor>=s.cursor,'refresh checkpoint regressed');
  const upper=target??a.latestRowid;need(upper<=a.latestRowid&&upper>=s.rowid,'invalid target rowid');
  const ds=db.prepare('SELECT rowid,key AS eventKey,wallet,mint,quote_symbol AS quoteSymbol,receipt_id AS receiptId FROM trade WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?').all(s.rowid,upper,limit);
  if(!ds.length)return null;
  const end=ds.at(-1).rowid,keys=new Map(ds.map(x=>[x.eventKey,x])),dirty=new Map(),mintGroups=new Map();
  need(keys.size===ds.length,'duplicate delta keys');
  for(const d of ds){need(d.receiptId<=a.checkpoint.cursor,'uncommitted delta');const k=groupKey(d);dirty.set(k,[]);const set=mintGroups.get(d.mint)??new Set();set.add(k);mintGroups.set(d.mint,set)}
  const q=db.prepare('SELECT '+cols+' FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.mint=? AND t.rowid<=?');
  let scanned=0,relevant=0,found=0;
  for(const [mint,groups] of mintGroups)for(const x of q.iterate(mint,end)){
   need(++scanned<=2000000,'mint-history scan budget exceeded; use a smaller batch');
   const k=groupKey(x);if(!groups.has(k))continue;
   need(++relevant<=500000&&linked(x)&&x.receiptId<=a.checkpoint.cursor,'invalid or oversized changed-group history');
   dirty.get(k).push(x);
   if(x.rowid>s.rowid){const d=keys.get(x.eventKey);need(d&&d.rowid===x.rowid&&groupKey(d)===k,'delta group membership mismatch');found++}
  }
  need(found===ds.length,'missing delta row');
  const patches=[...dirty.values()].map(rows=>buildGroupPatch(rows,s.rowid,end,s.states.get(rows[0]?.wallet)));
  return {fromRowid:s.rowid,throughRowid:end,checkpoint:a.checkpoint,observedAtMs:a.observedAtMs,events:ds.length,dirtyGroups:patches.length,scannedMintRows:scanned,relevantHistoryRows:relevant,lateOrSameSlotRows:patches.reduce((n,p)=>n+p.lateOrSameSlotRows,0),patches};
 })
}
function windowRead(db,source,s,plan){
 return tx(db,()=>{
  const a=anchor(db,source,s.r);need(a.latestSlot>=s.previous.latestSlot&&a.checkpoint.cursor>=s.previous.checkpoint.cursor,'observation checkpoint regressed');
  if(a.checkpoint.cursor===s.previous.checkpoint.cursor)need(a.checkpoint.hash===s.previous.checkpoint.hash,'same-cursor hash mismatch');
  const w=nextWindow(s.previous.upper,a.latestSlot,plan.width,plan.lag);if(!w)return null;
  const late=db.prepare('SELECT count(*) AS n FROM trade WHERE rowid>? AND rowid<=? AND slot>? AND slot<=?').get(s.previous.latestRowid,a.latestRowid,plan.anchor.latestSlot,s.previous.upper).n;
  const rows=readWindowRows(db,plan,w,a);
  return {...a,...w,lateInsidePreviouslySealedWindows:late,rows};
 })
}
function readWindowRows(db,plan,w,a){
 const q=db.prepare('SELECT '+cols+' FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.rowid>? AND t.rowid<=? AND t.slot BETWEEN ? AND ? ORDER BY t.rowid');
 const rows=[];for(const x of q.iterate(plan.anchor.latestRowid,a.latestRowid,w.lower,w.upper)){need(rows.length<200000&&linked(x)&&x.receiptId<=a.checkpoint.cursor&&x.rowid>plan.anchor.latestRowid,'invalid prospective observation');rows.push(x)}
 return rows;
}
function initial(seed,plan,planHash){
 return {...seed,rowid:seed.r.snapshot.canonicalRowid,cursor:seed.r.snapshot.cursor,previous:{...plan.anchor,upper:plan.anchor.latestSlot},seq:0,hash:planHash,bytes:0,windows:0,refreshes:0,refreshedEvents:0,observedEvents:0,convergenceObservations:0,late:0,caughtUpWindows:0,pending:null,epoch:0,lastRefreshWindow:-plan.refreshEvery,lastTiming:null};
}
function profilesForWindow(s,w){const yes=s.pending?.anchor&&activationAllowed(s.pending,w);return yes?{get:k=>s.pending.qualities.has(k)?compactQuality(s.pending.qualities.get(k)):s.active.get(k),has:k=>s.pending.qualities.has(k)||s.active.has(k)}:s.active}
function activate(s){for(const [w,q] of s.pending.qualities)s.active.set(w,compactQuality(q));s.epoch=s.pending.epoch;s.pending=null}
function replay(s,rec,plan){
 validateJournalRecord(rec,s.seq+1,s.hash);
 if(rec.kind==='REFRESH'){
  need(!s.pending&&rec.fromRowid===s.rowid&&rec.throughRowid>s.rowid&&rec.checkpoint.source===s.r.snapshot.source&&rec.checkpoint.cursor>=s.cursor&&rec.dirtyGroups===rec.patches.length,'invalid refresh ancestry');
  const qualities=applyPatches(s.states,rec.patches,rec.events);
  s.pending={epoch:s.refreshes+1,qualities,anchor:null};s.rowid=rec.throughRowid;s.cursor=rec.checkpoint.cursor;s.refreshes++;s.refreshedEvents+=rec.events;s.lastRefreshWindow=s.windows;
 }else if(rec.kind==='ACTIVATION'){
  need(s.pending&&!s.pending.anchor&&rec.epoch===s.pending.epoch&&rec.anchor.latestRowid>=s.rowid&&rec.anchor.checkpoint.cursor>=s.cursor&&rec.anchor.observedAtMs>=rec.refreshPublishedAtMs,'invalid activation anchor');s.pending.anchor=rec.anchor;
 }else{
  need(rec.lower===s.previous.upper+1&&rec.upper===rec.lower+plan.width-1&&rec.latestSlot>=rec.upper+plan.lag&&rec.checkpoint.cursor>=s.previous.checkpoint.cursor&&rec.latestRowid>=s.previous.latestRowid,'window sequence mismatch');
  if(s.pending?.anchor&&activationAllowed(s.pending,rec))activate(s);
  need(rec.qualityEpoch===s.epoch&&rec.events===rec.tokens.reduce((n,t)=>n+t.events,0)&&rec.knownAddresses+rec.unknownAddresses===rec.activeAddresses,'window quality or event mismatch');
  s.previous={checkpoint:rec.checkpoint,latestSlot:rec.latestSlot,latestRowid:rec.latestRowid,observedAtMs:rec.observedAtMs,upper:rec.upper};s.windows++;s.observedEvents+=rec.events;s.convergenceObservations+=rec.convergenceCandidates;s.late+=rec.lateInsidePreviouslySealedWindows;s.caughtUpWindows+=Number(rec.caughtUpAtRead);s.lastTiming=windowTiming(rec.upper,rec.latestSlot,plan.width,plan.lag);
 }
 s.seq++;
}
function append(root,s,plan,record){
 need(s.seq<MAX_RECORDS&&s.bytes<MAX_JOURNAL_BYTES,'journal capacity reached; archive under an explicit retention policy');
 const rec={version:SERVICE_VERSION,sequence:s.seq+1,previousArtifactSha256:s.hash,...record};
 const size=Buffer.byteLength(JSON.stringify(rec)+'\n');need(s.bytes+size<=MAX_JOURNAL_BYTES,'journal byte budget reached');
 // Commit before advancing in-memory state. A failed replay leaves the
 // immutable record visible and stops rather than silently skipping evidence.
 const out=durable(path.join(root,fileName(rec.sequence)),rec);replay(s,rec,plan);s.hash=out.hash;s.bytes+=out.bytes;
}
async function load(source,index,root,options,mode){
 const seedData=await seed(index),p=path.join(root,'plan.json');let plan,planHash;
 if(fs.existsSync(p)){
  const b=fs.readFileSync(p);plan=JSON.parse(b);planHash=sha(b);
  need(plan.version===SERVICE_VERSION&&plan.source===source&&plan.qualityIndex===index&&plan.qualityReportSha256===seedData.reportHash,'service plan identity mismatch');
 }else{
  need(mode==='run'&&!fs.existsSync(root),'existing incomplete service root; use a new root');
  const parent=fs.realpathSync(path.dirname(root));need([source,index,seedData.r.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'service root must be outside source and seed artifacts');
  const db=openDb(source);let a;try{a=tx(db,()=>anchor(db,source,seedData.r));const n=db.prepare('SELECT count(*) AS n FROM trade WHERE rowid<=?').get(seedData.r.snapshot.canonicalRowid).n;need(n===seedData.events,'seed canonical prefix count changed')}finally{db.close()}
  need(a.observedAtMs>=seedData.r.createdAtMs,'quality unavailable at anchor');
  plan={version:SERVICE_VERSION,scope:'PERSISTENT_PROSPECTIVE_LOCAL_OBSERVER',source,qualityIndex:index,qualityReportSha256:seedData.reportHash,anchor:a,width:32,lag:16,refreshEvery:options.refreshEvery,batchRows:options.batchRows,createdAtMs:Date.now(),coverageComplete:false,executionReady:false};
  fs.mkdirSync(root,{mode:0o700});planHash=durable(p,plan).hash;
 }
 const s=initial(seedData,plan,planHash),files=fs.readdirSync(root).filter(f=>/^record-\d{8}\.json$/.test(f)).sort(),auditDb=mode==='audit'?openDb(source):null;
 let verifiedRefreshes=0,verifiedWindows=0;
 try{for(const f of files){
  need(f===fileName(s.seq+1),'journal sequence gap');const b=fs.readFileSync(path.join(root,f)),rec=JSON.parse(b);validateJournalRecord(rec,s.seq+1,s.hash);
  if(auditDb&&rec.kind==='REFRESH'){
   const regenerated=delta(auditDb,source,s,plan.batchRows,rec.throughRowid);
   need(regenerated&&regenerated.fromRowid===rec.fromRowid&&regenerated.throughRowid===rec.throughRowid&&regenerated.events===rec.events&&JSON.stringify(regenerated.patches)===JSON.stringify(rec.patches),'canonical dirty-group replay mismatch');verifiedRefreshes++;
  }
  if(auditDb&&rec.kind==='WINDOW'){
   const rows=tx(auditDb,()=>readWindowRows(auditDb,plan,rec,rec)),profiles=profilesForWindow(s,rec);
   const o=observeWindow(rows,profiles,{lower:rec.lower,upper:rec.upper}),x=summarizeWindow(o,profiles);
   // Object order is deterministic for this service's rowid-ordered reads.
   need(JSON.stringify(o.rawFlows)===JSON.stringify(rec.rawFlows)&&JSON.stringify(x.tokens)===JSON.stringify(rec.tokens)&&x.events===rec.events&&x.convergenceCandidates===rec.convergenceCandidates,'canonical window replay mismatch');verifiedWindows++;
  }
  replay(s,rec,plan);s.hash=sha(b);s.bytes+=b.length;need(s.seq<=MAX_RECORDS&&s.bytes<=MAX_JOURNAL_BYTES,'journal exceeds configured limits');
 }}finally{auditDb?.close()}
 return {s,plan,verifiedRefreshes,verifiedWindows};
}
function report(s,plan,status,extra={}){
 return {version:SERVICE_VERSION,status,seedWallets:s.r.counts.wallets,workingWallets:s.states.size,activeWallets:s.active.size,qualityEpoch:s.epoch,refreshes:s.refreshes,refreshedEvents:s.refreshedEvents,derivedThroughRowid:s.rowid,seedRowid:s.r.snapshot.canonicalRowid,windows:s.windows,observedEvents:s.observedEvents,convergenceObservations:s.convergenceObservations,lateRowsDetected:s.late,caughtUpWindows:s.caughtUpWindows,lastTiming:s.lastTiming,pendingEpoch:s.pending?.epoch??null,lastWindowUpper:s.previous.upper,journalRecords:s.seq,journalBytes:s.bytes,lastArtifactSha256:s.hash,qualityReportSha256:plan.qualityReportSha256,coverageComplete:false,netProfitVerified:false,independentOwnershipVerified:false,statisticalEdgeVerified:false,executionReady:false,rpcRequests:0,...extra};
}
async function main(){
 const [cmd,dir,indexArg,rootArg,w='24',every='2',batch='2000',poll='5',cap='120']=process.argv.slice(2);
 need(['run','audit'].includes(cmd)&&dir&&indexArg&&rootArg,'usage: category5-wallet-service.mjs run|audit DIRECTORY INDEX ROOT [WINDOWS=24; 0=continuous] [REFRESH_EVERY=2] [BATCH_ROWS=2000] [POLL_SECONDS=5] [MAX_POLLS=120; 0=unlimited]');
 const source=fs.realpathSync(dir),index=fs.realpathSync(indexArg),root=path.resolve(rootArg),windows=int(w,0,1200),refreshEvery=int(every,1,120),batchRows=int(batch,1,10000),pollSeconds=int(poll,5,120),maxPolls=int(cap,0,10000);
 const {s,plan,verifiedRefreshes,verifiedWindows}=await load(source,index,root,{refreshEvery,batchRows},cmd);
 if(cmd==='audit'){
  const db=openDb(source);let verified;try{verified=tx(db,()=>{const a=anchor(db,source,s.r),n=db.prepare('SELECT count(*) AS n FROM trade WHERE rowid<=?').get(s.rowid).n;need(a.latestRowid>=s.rowid&&n===s.events+s.refreshedEvents,'canonical prefix population mismatch');return n})}finally{db.close()}
  const checks={journalChainReplayed:true,canonicalPopulationExact:verified===s.events+s.refreshedEvents,derivedWalletCountsExact:[...s.states.values()].reduce((n,x)=>n+x.observations,0)===verified,windowSequenceContinuous:true,refreshDeltaConserved:true,canonicalDirtyGroupsReplayed:verifiedRefreshes===s.refreshes&&verifiedRefreshes>0,canonicalWindowsReplayed:verifiedWindows===s.windows&&verifiedWindows>0,activatedRefreshedQuality:s.epoch>0,observationWindowsCompleted:s.windows>0,latestWindowCaughtUp:s.lastTiming?.caughtUpAtRead===true};
  console.log(JSON.stringify(report(s,plan,'AUDIT_COMPLETE',{checks,category5OperationalAcceptance:Object.values(checks).every(Boolean),verifiedRefreshes,verifiedWindows,eventPrefixVerified:false}),null,2));return;
 }
 need(plan.refreshEvery===refreshEvery&&plan.batchRows===batchRows,'resume must use original refresh policy');
 const db=openDb(source);let stop=false;const stopFn=()=>{stop=true};process.on('SIGTERM',stopFn);process.on('SIGINT',stopFn);
 const start=s.windows;let polls=0;
 try{
  console.log(JSON.stringify(report(s,plan,'STARTED_OR_RESUMED')));
  while(!stop&&(windows===0||s.windows-start<windows)&&(maxPolls===0||polls<maxPolls)){
   polls++;
   if(s.pending&&!s.pending.anchor){
    const publishedAtMs=Date.now(),a=tx(db,()=>anchor(db,source,s.r));
    append(root,s,plan,{kind:'ACTIVATION',epoch:s.pending.epoch,refreshPublishedAtMs:publishedAtMs,anchor:a});
   }
   const q=windowRead(db,source,s,plan);
   if(q){
    const {rows,...meta}=q,willActivate=s.pending?.anchor&&activationAllowed(s.pending,q);
    // Use an overlay for the computation; commit activation only by replaying
    // the durable observation record.
    const profiles=profilesForWindow(s,q);
    const o=observeWindow(rows,profiles,{lower:q.lower,upper:q.upper}),summary=summarizeWindow(o,profiles),active=new Set(rows.map(x=>x.wallet)),known=[...active].filter(w=>profiles.has(w)).length,timing=windowTiming(q.upper,q.latestSlot,plan.width,plan.lag);
    append(root,s,plan,{kind:'WINDOW',...meta,...timing,qualityEpoch:willActivate?s.pending.epoch:s.epoch,activeAddresses:active.size,knownAddresses:known,unknownAddresses:active.size-known,rawFlows:o.rawFlows,...summary,coverageComplete:false,executionReady:false});
    console.log(JSON.stringify({window:s.windows,qualityEpoch:s.epoch,events:summary.events,convergenceCandidates:summary.convergenceCandidates,...timing,lateInsidePreviouslySealedWindows:q.lateInsidePreviouslySealedWindows}));
   }
   if(!stop&&!s.pending&&s.windows-s.lastRefreshWindow>=plan.refreshEvery&&(q===null||s.lastTiming?.caughtUpAtRead)){
    const started=Date.now(),d=delta(db,source,s,plan.batchRows);
    if(d){const refreshMs=Date.now()-started;append(root,s,plan,{kind:'REFRESH',...d,refreshMs});const h=tx(db,()=>anchor(db,source,s.r));console.log(JSON.stringify({refresh:s.refreshes,events:d.events,dirtyGroups:d.dirtyGroups,scannedMintRows:d.scannedMintRows,lateOrSameSlotRows:d.lateOrSameSlotRows,throughRowid:s.rowid,projectionRowidDistance:h.latestRowid-s.rowid,refreshMs}))}
   }
   if(!stop&&(windows===0||s.windows-start<windows)&&(maxPolls===0||polls<maxPolls))await sleep(monitorDelayMs(q!==null,pollSeconds));
  }
  console.log(JSON.stringify(report(s,plan,stop?'STOPPED_CLEANLY':windows>0&&s.windows-start>=windows?'WINDOW_TARGET_REACHED':'POLL_BUDGET_EXHAUSTED',{invocationWindows:s.windows-start,polls}),null,2));
 }finally{db.close();process.off('SIGTERM',stopFn);process.off('SIGINT',stopFn)}
}
try{await main()}catch(e){console.error(e.stack??e);process.exitCode=1}
