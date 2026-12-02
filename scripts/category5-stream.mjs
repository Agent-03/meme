#!/usr/bin/env node
// Streaming Category 5: existing Rust projection -> bounded wallet groups -> compressed derived intelligence.
// No duplicate raw database, raw JSONL file, new provider requests, or source schema writes.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createGzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {profile,nativeRecord,nativeProfile,forwardWindow,profileFlowBuckets,need,raw,key,SOL,USDC} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
const VERSION='RUST-CATEGORY5-STREAM-2',HERE=path.dirname(fileURLToPath(import.meta.url)),BIN=path.resolve(HERE,'../target/release'),DEFAULT_WALLET_ROWS=500000,HARD_WALLET_ROWS=1000000,MAX_NATIVE_WALLET=50000,MAX_NATIVE=250000;
const json=x=>JSON.stringify(x),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const sha=s=>createHash('sha256').update(s).digest('hex');
const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
function fileSha(p){const h=createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1024*1024);try{for(;;){const n=fs.readSync(fd,b,0,b.length,null);if(!n)break;h.update(b.subarray(0,n));}}finally{fs.closeSync(fd)}return h.digest('hex')}
function write(p,v){fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx',mode:0o600})}
function int(x,lo,hi){const n=Number(x);need(Number.isSafeInteger(n)&&n>=lo&&n<=hi,'numeric option outside bound');return n}
function opts(args,allowed){const o={};for(let i=0;i<args.length;i+=2){const k=args[i].slice(2);need(args[i].startsWith('--')&&allowed.includes(k)&&args[i+1]!==undefined&&!Object.hasOwn(o,k),'invalid/duplicate option');o[k]=args[i+1]}return o}
function newRoot(p,src){const parent=fs.realpathSync(path.dirname(path.resolve(p))),root=path.join(parent,path.basename(p));need(root!==src&&!root.startsWith(src+path.sep)&&!fs.existsSync(root),'new research directory outside source required');fs.mkdirSync(root,{mode:0o700});return root}
async function* childRows(bin,args){
 const child=spawn(bin,args.map(String),{stdio:['ignore','pipe','inherit']});
 const done=new Promise(resolve=>{child.once('error',e=>resolve({error:e}));child.once('close',(code,signal)=>resolve({code,signal}));});
 try{
  const rl=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
  for await(const line of rl){need(line.length>0,'empty evidence line');yield JSON.parse(line)}
  const result=await done;need(result.code===0,'native stream failed: '+(result.error?.message??result.signal??result.code));
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await done}
}
function gzWriter(p){
 const gz=createGzip({level:3}),file=fs.createWriteStream(p,{flags:'wx',mode:0o600}),done=pipeline(gz,file);
 // Attach a rejection handler immediately; finish still propagates failures.
 done.catch(()=>{});
 return {async put(v){if(!gz.write(json(v)+'\n'))await once(gz,'drain')},async close(){gz.end();await done},abort(){gz.destroy();file.destroy()}};
}
function validateRow(r,h){
 need(r.type==='trade'&&/^[a-f0-9]{64}$/.test(r.eventKey)&&typeof r.wallet==='string'&&r.wallet.length<=44&&r.wallet.length>=32&&typeof r.signature==='string'&&r.signature.length<=88&&r.signature.length>=64,'invalid compact identity');
 need(Number.isSafeInteger(r.rowid)&&r.rowid>0&&r.rowid<=h.canonicalRowid&&Number.isSafeInteger(r.receiptId)&&r.receiptId>0&&r.receiptId<=h.cursor,'invalid compact row provenance');
 need(raw(r.baseRaw)&&raw(r.quoteRaw)&&r.baseRaw!=='0'&&r.quoteRaw!=='0'&&['buy','sell'].includes(r.side)&&['SOL','USDC'].includes(r.quoteSymbol),'invalid compact amount');
 const usd=r.grossUsd!==null&&Number.isFinite(r.grossUsd)&&Number.isSafeInteger(Math.round(r.grossUsd*1e6))?r.grossUsd:null;
 return {...r,grossUsd:usd,quoteMint:r.quoteSymbol==='SOL'?SOL:USDC,quoteDecimals:r.quoteSymbol==='SOL'?9:6,baseDecimals:6,segment:'OBSERVED_CAPTURE_GAPS_UNVERIFIED'};
}
function prefixHash(rows,max){const h=createHash('sha256');let count=0;for(const r of rows){if(r.rowid>max)continue;const {payload,launchEvidence,...stable}=r;void payload;void launchEvidence;h.update(json(ordered(stable))+'\n');count++}return {count,sha256:h.digest('hex')}}
function sumFlows(totals,rows){for(const r of rows){const k=r.quoteSymbol+':'+r.side,x=totals[k]??={events:0,base:0n,quote:0n};x.events++;x.base+=BigInt(r.baseRaw);x.quote+=BigInt(r.quoteRaw)}}
function stringFlows(t){return Object.fromEntries(Object.entries(t).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,{events:x.events,base:String(x.base),quote:String(x.quote)}]))}
function verifyRoot(root){const r=read(path.join(root,'report.json'));need(r.version===VERSION,'wrong stream report');for(const [n,h] of Object.entries(r.artifactSha256)){need(fileSha(path.join(root,n))===h,'artifact hash mismatch '+n)}return r}
function implementation(){
 const files=['meme-wallet-stream','meme-wallet-evidence'].map(n=>path.join(BIN,n)).concat(['category5-wallet.mjs','category5-raw-fifo.mjs','wallet-accounting.mjs','wallet-fingerprint.mjs','wallet-discovery.mjs','wallet-history-accounting.mjs','wallet-history-mediated.mjs','wallet-reconcile.mjs','native-decoder.mjs','native-schema.mjs'].map(n=>path.resolve(HERE,'../mi',n)),fileURLToPath(import.meta.url));
 return Object.fromEntries(files.map(p=>[path.basename(p),fileSha(p)]));
}
async function nativeAudit(source,h,recent,writer){
 const byWallet=new Map(),seen=new Map(),conflicts=new Set();
 let header=null,end=null,nativeRows=0,refused=0,errors=0,matchedSignatures=0,matchedParticipantRows=0;
 const add=(wallet,sig,r)=>{let m=byWallet.get(wallet);if(!m){m=new Map();byWallet.set(wallet,m)}m.set(sig,r)};
 // Missing records are explicit for every sampled canonical participant/signature.
 for(const [sig,rows] of recent)for(const r of rows)add(r.wallet,sig,{wallet:r.wallet,signature:sig,slot:r.slot,status:'MISSING_TRANSACTION'});
 for await(const v of childRows(path.join(BIN,'meme-wallet-evidence'),['native',source,h.nativeAfterExclusive,h.cursor,h.checkpointHash])){
  need(!end,'unexpected native rows after footer');
  if(v.type==='header'){need(!header&&v.afterExclusive===h.nativeAfterExclusive&&v.throughInclusive===h.cursor&&v.checkpointHash===h.checkpointHash,'native header mismatch');header=v;continue}
  need(header,'missing native header');if(v.type==='end'){end=v;continue}
  if(v.type==='refused'){refused++;continue}
  need(v.type==='transaction','unexpected native row');nativeRows++;
  const observed=recent.get(v.signature);if(!observed)continue;
  const hash=sha(json(ordered(v.transaction))),prev=seen.get(v.signature);
  if(prev){if(prev.hash!==hash||prev.slot!==v.slot)conflicts.add(v.signature);continue}
  seen.set(v.signature,{hash,slot:v.slot});matchedSignatures++;
  if(observed.some(r=>r.slot!==v.slot)){conflicts.add(v.signature);continue}
  let decoded;try{decoded=decodeTransactionEvents(v.transaction)}catch(e){errors++;for(const wallet of new Set(observed.map(r=>r.wallet)))add(wallet,v.signature,{wallet,signature:v.signature,slot:v.slot,status:'DERIVATION_ERROR',receiptId:v.receiptId,receiptHash:v.receiptHash});continue}
  for(const wallet of new Set(observed.map(r=>r.wallet))){
   let r;try{r=nativeRecord(v.transaction,wallet,v.signature,v.slot,observed.filter(x=>x.wallet===wallet),decoded)}catch(e){errors++;r={wallet,signature:v.signature,slot:v.slot,status:'DERIVATION_ERROR',reason:String(e.message??e).slice(0,160)}}
   add(wallet,v.signature,{...r,receiptId:v.receiptId,receiptHash:v.receiptHash,finalizedVerified:false});matchedParticipantRows++;
  }
 }
 need(header&&end&&end.nativeRows===nativeRows&&end.refused===refused&&end.receiptsScanned===h.cursor-h.nativeAfterExclusive&&end.checkpointHash===h.checkpointHash,'native stream incomplete');
 let missing=0,direct=0,mediated=0,usdc=0,matchedSales=0,profiled=0,excluded=0,partial=0;
 for(const [wallet,rs] of byWallet){
  for(const [sig,r] of rs)if(conflicts.has(sig))rs.set(sig,{wallet,signature:sig,slot:r.slot,status:'CONFLICTING_NATIVE_RECEIPTS'});
  const records=[...rs.values()];
  for(const r of records){missing+=Number(r.status==='MISSING_TRANSACTION');direct+=Number(r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE'&&r.canonicalEventBound===true);mediated+=Number(r.mediated?.qualified===true&&r.canonicalEventBound===true);usdc+=Number(!!r.usdcAccountFlow)}
  if(records.length>MAX_NATIVE_WALLET){excluded++;await writer.put({wallet,status:'NATIVE_HISTORY_BUDGET_EXCLUDED',records:records.length});continue}
  const p=nativeProfile(records);matchedSales+=p.matchedSales;partial+=p.partialTransactions;profiled++;
  // Derived balances/roles/receipt hashes, not full source transactions.
  await writer.put({wallet,records,profile:p});
 }
 return {nativeRows,refused,matchedSignatures,matchedParticipantRows,missing,errors,conflicts:conflicts.size,direct,mediated,usdc,matchedSales,profiled,excluded,partial,receiptsScanned:end.receiptsScanned,scope:'OBSERVED_CANONICAL_PARTICIPANTS_IN_NATIVE_RECEIPT_WINDOW'};
}
async function capture(o){
 const source=fs.realpathSync(o.directory),root=newRoot(o.root,source),baseline=o.baseline?fs.realpathSync(o.baseline):null,prior=baseline?verifyRoot(baseline):null,cohort=baseline?read(path.join(baseline,'cohort.json')):null;
 const impl=implementation();if(prior)need(json(ordered(impl))===json(ordered(prior.implementationSha256)),'frozen implementation changed');
 const max=int(o['max-trades']??20000000,1,20000000),span=int(o['native-span']??500000,1,1000000);
 const maxWalletRows=int(o['max-wallet-rows']??prior?.processing?.maxWalletRows??DEFAULT_WALLET_ROWS,1,HARD_WALLET_ROWS);
 if(prior)need(maxWalletRows===prior.processing.maxWalletRows,'frozen wallet row budget changed; new baseline required');
 const writer=gzWriter(path.join(root,'wallet-profiles.ndjson.gz')),nativeWriter=gzWriter(path.join(root,'native-profiles.ndjson.gz'));
 let h=null,end=null,launchCount=0,markCount=0,recentCount=0,seenCount=0,walletCount=0,profiled=0,group=[],current=null,groupCount=0,largestWalletRows=0,largeWallets=0,groupTotals={};
 const launches=new Map(),marks=new Map(),recent=new Map(),top=[],totals={},profileTotals={},forward=[];
 const metrics={withIntervals:0,withHolding:0,withLaunchAge:0,withSizing:0,withPatterns:0,systematicCandidates:0,consistencySampleWallets:0,descriptiveEligible:0,rawMatchedSOL:0,rawMatchedUSDC:0,rawMarkedSOL:0,rawMarkedUSDC:0};
 const selected=new Map((cohort?.wallets??[]).map(w=>[w.wallet,w]));
 async function flush(){
  if(current===null)return;walletCount++;
  need(group.length===groupCount,'wallet group mismatch');
  largestWalletRows=Math.max(largestWalletRows,groupCount);largeWallets+=Number(groupCount>50000);
  const proof=prefixHash(group,h.canonicalRowid);
  const walletMarks={};for(const r of group){const k=json([r.mint,r.quoteSymbol]);if(marks.has(k))walletMarks[k]=marks.get(k)}
  const p=profile(current,group,walletMarks,h.asOfMs);
  need(p.wallet===current&&p.observations===groupCount,'generated profile identity/count mismatch');
  const buckets=profileFlowBuckets(p);
  need(json(stringFlows(buckets))===json(stringFlows(groupTotals)),'generated profile raw flow mismatch: '+current);
  for(const [k,b] of Object.entries(buckets)){const a=profileTotals[k]??={events:0,base:0n,quote:0n};a.events+=b.events;a.base+=b.base;a.quote+=b.quote;}
  profiled++;
  const b=p.behavior,q=p.research.qualification;
  metrics.withIntervals+=Number(b.frequency.intervalSeconds.samples>0);metrics.withHolding+=Number(b.holding.samples>0);metrics.withLaunchAge+=Number(b.entryTiming.samples>0);metrics.withSizing+=Number(b.fixedSizing.byQuote.length>0);metrics.withPatterns+=Number(b.patterns.sideTransitions>0);metrics.systematicCandidates+=Number(p.research.systematic);metrics.consistencySampleWallets+=Number(q.gates.sample&&q.gates.diversity);metrics.descriptiveEligible+=Number(Object.values(q.gates).every(Boolean));
  for(const sym of ['SOL','USDC']){metrics['rawMatched'+sym]+=p.rawLedger.byQuote[sym]?.matched??0;metrics['rawMarked'+sym]+=p.rawLedger.byQuote[sym]?.markedPositions??0}
  const {usdPositions,usdOutcomes,...compact}=p;void usdPositions;void usdOutcomes;
  await writer.put({...compact,sourcePrefix:proof});
  if(!cohort&&groupCount>=2){top.push({wallet:current,observations:groupCount,sourcePrefix:proof});top.sort((a,b)=>b.observations-a.observations||a.wallet.localeCompare(b.wallet));if(top.length>64)top.pop()}
  if(cohort){const old=selected.get(current);need(old,'unexpected wallet outside frozen cohort');
   const pre=prefixHash(group,cohort.canonicalRowid);const parity=pre.count===old.sourcePrefix.count&&pre.sha256===old.sourcePrefix.sha256;
   forward.push({wallet:current,prefixParity:parity,...forwardWindow(group,cohort,[],h.asOfMs)});
  }
  if(profiled%10000===0)console.error('Profiled wallets:',profiled,'canonical rows consumed:',seenCount);
 }
 try{
  const args=[source,max,span,...(cohort?[path.join(baseline,'cohort.json'),cohort.cursor,cohort.checkpointHash]:[])];
  console.error('A/B/C: streaming canonical trades directly into wallet intelligence (no raw export or SQLite copy)');
  for await(const r of childRows(path.join(BIN,'meme-wallet-stream'),args)){
   need(!end,'projection data after footer');
   if(r.type==='header'){need(!h&&r.phase==='RUST.5-WALLET-STREAM-1','invalid header');h=r;if(prior)need(h.source===prior.snapshot.source&&h.cursor>=cohort.cursor&&h.canonicalRowid>=cohort.canonicalRowid,'forward source changed');continue}
   need(h,'missing header');
   if(r.type==='end'){await flush();end=r;continue}
   if(r.type==='launch'){launchCount++;const old=launches.get(r.mint);if(!launches.has(r.mint))launches.set(r.mint,r);else if(!old||old.eventKey!==r.eventKey)launches.set(r.mint,null);continue}
   if(r.type==='mark'){markCount++;const k=json([r.mint,r.quoteSymbol]),old=marks.get(k);if(!old||old.slot<r.slot)marks.set(k,r);else if(old.slot===r.slot&&old.eventKey!==r.eventKey)marks.set(k,{...old,ambiguous:true});continue}
   const v=validateRow(r,h);
   if(current!==v.wallet){need(current===null||current<v.wallet,'wallet stream not grouped');await flush();current=v.wallet;group=[];groupCount=0;groupTotals={};need(key(current),'invalid wallet key')}
   groupCount++;seenCount++;need(groupCount<=maxWalletRows,'wallet '+current+' exceeds --max-wallet-rows '+maxWalletRows+'; no partial profile or acceptance report (raise within hard bound or implement external-memory profile)');
   sumFlows(totals,[v]);sumFlows(groupTotals,[v]);
   const l=launches.get(v.mint);if(l&&l.receiptId<=v.receiptId&&l.slot<=v.slot&&l.receivedAt<=v.receivedAt&&l.chainAt<=v.chainAt)v.launchEvidence={...l,source:'NATIVE_CREATE_EVENT'};
   // The native evidence window retains the payload separately; the full wallet profile does not need it.
   const {payload:unusedPayload,...compactRow}=v;void unusedPayload;group.push(compactRow);
   if(v.receiptId>h.nativeAfterExclusive){need(typeof v.payload==='string','recent payload unavailable');recentCount++;need(recentCount<=MAX_NATIVE,'bounded native witness budget exceeded; reduce --native-span (no silent truncation)');
    let rs=recent.get(v.signature);if(!rs){rs=[];recent.set(v.signature,rs)}rs.push(v);
   }
  }
  need(h&&end&&end.checkpointHash===h.checkpointHash&&seenCount===end.canonicalRows&&walletCount===end.wallets&&launchCount===end.launchRows&&markCount===end.markRows&&recentCount===end.nativeWindowRows,'compact stream count/hash mismatch');
  need(cohort||seenCount===h.canonicalRows,'full canonical membership incomplete');
  need(json(stringFlows(totals))===json(ordered(end.rawFlows))||json(ordered(stringFlows(totals)))===json(ordered(end.rawFlows)),'Rust/Node exact raw flow mismatch');
  const frozen=cohort??{version:VERSION,cursor:h.cursor,checkpointHash:h.checkpointHash,canonicalRowid:h.canonicalRowid,cutoffSlot:h.maxSlot,selectedAt:Date.now(),wallets:top,selection:'FIXED_TOP_OBSERVED_ACTIVITY_NOT_PROFIT_RANKING'};
  if(!cohort)frozen.deadlineAt=frozen.selectedAt+7*86400000;
  need(frozen.wallets.length>0,'no cohort candidates');write(path.join(root,'cohort.json'),frozen);
  await writer.close();
  // Release baseline-only maps before scanning the bounded archive window.
  launches.clear();marks.clear();group=[];
  console.error('A/C: deriving bounded native transaction evidence directly from archive');
  const native=await nativeAudit(source,h,recent,nativeWriter);await nativeWriter.close();recent.clear();
  console.error('D: finalizing compressed derived intelligence and manifest');
  const integrity={canonicalPopulationExact:seenCount===end.canonicalRows&&(!cohort?seenCount===h.canonicalRows:walletCount===selected.size),walletPartitionExact:profiled===walletCount,independentRawFlowsExact:json(ordered(stringFlows(totals)))===json(ordered(end.rawFlows)),profileRawFlowsExact:profiled===walletCount&&json(ordered(stringFlows(profileTotals)))===json(ordered(end.rawFlows)),nativeDerivationErrors:native.errors===0,nativeReceiptConflicts:native.conflicts===0,cohortPrefixExact:!cohort||forward.length===selected.size&&forward.every(r=>r.prefixParity)};
  const artifacts=['wallet-profiles.ndjson.gz','native-profiles.ndjson.gz','cohort.json'];
  const result={version:VERSION,phase:'RUST.5-STREAMING-WALLET-RESEARCH',snapshot:h,sourceSummary:end,metrics:{...metrics,walletCount,profiled,excluded:0,excludedRows:0,seenCount,largestWalletRows,largeWallets},processing:{maxWalletRows,hardWalletRows:HARD_WALLET_ROWS,maxNativeWalletRows:MAX_NATIVE_WALLET},rawFlowReconciliation:{canonical:end.rawFlows,profiles:stringFlows(profileTotals)},native,integrity,forward:cohort?{wallets:forward.length,observedWallets:forward.filter(x=>x.futureEvents>0).length,futureEvents:forward.reduce((n,x)=>n+x.futureEvents,0),matchedWalletMintPairs:forward.reduce((n,x)=>n+x.matchedNewMints,0),rows:forward}:null,
    baseline,implementationSha256:impl,artifactSha256:Object.fromEntries(artifacts.map(n=>[n,fileSha(path.join(root,n))])),artifactBytes:Object.fromEntries(artifacts.map(n=>[n,fs.statSync(path.join(root,n)).size])),
    rawExportWritten:false,newSqliteDatabaseWritten:false,sourceDataModified:false,rpcRequests:0,category5Green:false,coverageComplete:false,inventoryVerified:false,netProfitVerified:false,executionReady:false,statisticalEdgeVerified:false,
    limitations:['The source remains the existing read-only SQLite canonical projection; profiles are compressed research outputs, not a new primary database. Rust streams and independently sums raw quantities; vetted Node algorithms still calculate profiles and native attribution.','Full historical address coverage, exact net accounting and independent qualification remain pending. Native scope is bounded to observed participants in the selected receipt window.','Follow scans the existing source for the frozen cohort only; it does not copy or reprofile the full population. Full incremental production projection is not yet implemented.','Canonical profiles above the former 50k limit are processed intact within the explicit wallet budget; exceeding the budget aborts the capture. Native record limits are separate and remain explicit; profile conservation is not inventory or net-profit verification.']};
  need(integrity.canonicalPopulationExact&&integrity.walletPartitionExact&&integrity.independentRawFlowsExact&&integrity.profileRawFlowsExact,'canonical/profile reconciliation failed; no acceptance report');
  write(path.join(root,'report.json'),result);console.log(JSON.stringify(result,null,2));return result;
 }catch(e){writer.abort();nativeWriter.abort();throw e}
}
const [command,...args]=process.argv.slice(2);
try{need(command==='capture','usage: category5-stream.mjs capture --directory DIR --root NEW_DIR [--baseline BASE] [--native-span N] [--max-trades N] [--max-wallet-rows N]');const o=opts(args,['directory','root','baseline','native-span','max-trades','max-wallet-rows']);need(o.directory&&o.root,'directory and root required');await capture(o)}catch(e){console.error(e.stack??e);process.exitCode=1}
