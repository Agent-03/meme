#!/usr/bin/env node
// Offline, isolated Category 5 research sidecar. No RPC calls or runtime mutations.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {VERSION,need,key,validateTrade,profile,nativeRecord,nativeProfile,forwardWindow} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
const HERE=path.dirname(fileURLToPath(import.meta.url)),DEFAULT_BIN=path.resolve(HERE,'../target/release/meme-wallet-evidence');
const MAX_WALLET=50000,COHORT_SIZE=64;
const json=x=>JSON.stringify(x);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const write=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2)+'\n',{flag:'wx'});
const sha=s=>createHash('sha256').update(s).digest('hex');
function fileSha(p){const h=createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(4*1024*1024);try{for(;;){const n=fs.readSync(fd,b,0,b.length,null);if(!n)break;h.update(b.subarray(0,n));}}finally{fs.closeSync(fd)}return h.digest('hex')}
function ordered(x){if(Array.isArray(x))return x.map(ordered);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])]));return x}
function opts(args){const o={};for(let i=0;i<args.length;i+=2){need(args[i].startsWith('--')&&args[i+1]!==undefined&&!Object.hasOwn(o,args[i].slice(2)),'expected unique --option value pairs');o[args[i].slice(2)]=args[i+1]}return o}
function int(x,lo,hi){const n=Number(x);need(Number.isSafeInteger(n)&&n>=lo&&n<=hi,'numeric option out of bounds');return n}
function newRoot(root,source){const p=path.resolve(root),parent=fs.realpathSync(path.dirname(p)),resolved=path.join(parent,path.basename(p)),src=fs.realpathSync(source);need(resolved!==src&&!resolved.startsWith(src+path.sep)&&!fs.existsSync(resolved),'new research root outside source required');fs.mkdirSync(resolved,{mode:0o700});return resolved}
function run(bin,args,file){const fd=fs.openSync(file,'wx',0o600);try{const r=spawnSync(bin,args.map(String),{stdio:['ignore',fd,'inherit']});need(!r.error&&r.status===0,'native evidence bridge failed: '+(r.error?.message??r.status));}finally{fs.closeSync(fd)}}
async function* lines(file){const stream=readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});for await(const l of stream){need(l.length>0,'empty evidence line');yield JSON.parse(l)}}
function open(file,ro=false){const db=new DatabaseSync(file,{readOnly:ro});db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');if(ro)db.exec('PRAGMA query_only=ON');return db}
const schema=String.raw`CREATE TABLE launch(mint TEXT PRIMARY KEY,record TEXT NOT NULL,ambiguous INTEGER NOT NULL DEFAULT 0);
CREATE TABLE trade(key TEXT PRIMARY KEY,wallet TEXT NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,side TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,receipt INTEGER NOT NULL,chain INTEGER NOT NULL,received INTEGER NOT NULL,base TEXT NOT NULL,amount TEXT NOT NULL,record TEXT NOT NULL);
CREATE TABLE mark(mint TEXT NOT NULL,quote TEXT NOT NULL,slot INTEGER NOT NULL,record TEXT NOT NULL,ambiguous INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(mint,quote));
CREATE TABLE wallet(wallet TEXT PRIMARY KEY,n INTEGER NOT NULL,first_slot INTEGER NOT NULL,last_slot INTEGER NOT NULL,first_at INTEGER NOT NULL,last_at INTEGER NOT NULL);
CREATE TABLE native_tx(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,receipt INTEGER NOT NULL,hash TEXT NOT NULL,content_hash TEXT NOT NULL,record TEXT NOT NULL,conflict INTEGER NOT NULL DEFAULT 0);
CREATE TABLE native_receipt(receipt INTEGER PRIMARY KEY,hash TEXT NOT NULL,signature TEXT,slot INTEGER,status TEXT NOT NULL);
CREATE TABLE native_history(wallet TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,status TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(wallet,signature,slot));
CREATE TABLE profile(wallet TEXT PRIMARY KEY,status TEXT NOT NULL,n INTEGER NOT NULL,record TEXT NOT NULL);
CREATE TABLE position(wallet TEXT NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(wallet,mint,quote));
CREATE TABLE outcome(wallet TEXT NOT NULL,event_key TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(wallet,event_key));
CREATE TABLE native_profile(wallet TEXT PRIMARY KEY,record TEXT NOT NULL);
CREATE TABLE forward(wallet TEXT PRIMARY KEY,record TEXT NOT NULL);
`;
function tick(db,n){if(n%5000===0){db.exec('COMMIT; BEGIN');}}
async function importProjection(db,file){
 const launch=db.prepare('INSERT INTO launch(mint,record) VALUES(?,?) ON CONFLICT(mint) DO UPDATE SET ambiguous=1 WHERE launch.record!=excluded.record');
 const trade=db.prepare('INSERT INTO trade VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
 const mark=db.prepare('INSERT INTO mark(mint,quote,slot,record) VALUES(?,?,?,?) ON CONFLICT(mint,quote) DO UPDATE SET ambiguous=CASE WHEN excluded.slot=mark.slot THEN 1 ELSE 0 END,slot=excluded.slot,record=excluded.record WHERE excluded.slot>=mark.slot');
 let h=null,end=null,n=0,l=0;db.exec('BEGIN');
 try{for await(const r of lines(file)){
  need(!end,'unexpected data after snapshot footer');
  if(r.type==='header'){need(!h&&r.phase==='RUST.5-WALLET-SNAPSHOT-1','invalid snapshot header');h=r;continue}
  need(h,'snapshot header missing');
  if(r.type==='end'){end=r;continue}
  if(r.type==='launch'){need(key(r.mint)&&Number.isSafeInteger(r.receiptId)&&r.receiptId<=h.cursor,'invalid launch');launch.run(r.mint,json(r));l++;continue}
  const v=validateTrade(r,h.cursor);
  trade.run(v.eventKey,v.wallet,v.mint,v.quoteSymbol,v.side,v.signature,v.slot,v.receiptId,v.chainAt,v.receivedAt,v.baseRaw,v.quoteRaw,json(v));
  mark.run(v.mint,v.quoteSymbol,v.slot,json({eventKey:v.eventKey,slot:v.slot,chainAt:v.chainAt,receivedAt:v.receivedAt,quoteRaw:v.quoteRaw,baseRaw:v.baseRaw}));
  n++;tick(db,n);
 }need(h&&end&&n===h.canonicalRows&&n===end.canonicalRows&&l===end.launchRows&&end.checkpointHash===h.checkpointHash,'projection count/hash mismatch');db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e}
 db.exec('CREATE INDEX trade_wallet_slot ON trade(wallet,slot,signature,key);CREATE INDEX trade_signature_slot ON trade(signature,slot);CREATE INDEX trade_receipt ON trade(receipt);CREATE INDEX trade_mint_quote_slot ON trade(mint,quote,slot);INSERT INTO wallet SELECT wallet,count(*),min(slot),max(slot),min(chain),max(chain) FROM trade GROUP BY wallet;');
 return {...h,launchRows:l};
}
async function importNative(db,file,header){
 let h=null,end=null,n=0,refused=0;
 const save=db.prepare('INSERT INTO native_receipt VALUES(?,?,?,?,?)');
 const insert=db.prepare('INSERT INTO native_tx(signature,slot,receipt,hash,content_hash,record) VALUES(?,?,?,?,?,?) ON CONFLICT(signature) DO UPDATE SET conflict=1 WHERE native_tx.slot!=excluded.slot OR native_tx.content_hash!=excluded.content_hash');
 db.exec('BEGIN');try{for await(const r of lines(file)){
  need(!end,'native data after footer');
  if(r.type==='header'){need(!h&&r.phase==='RUST.5-WALLET-NATIVE-1'&&r.throughInclusive<=header.cursor,'invalid native header');h=r;continue}
  need(h,'native header missing');if(r.type==='end'){end=r;continue}
  need(Number.isSafeInteger(r.receiptId)&&r.receiptId>h.afterExclusive&&r.receiptId<=h.throughInclusive&&/^[a-f0-9]{64}$/.test(r.receiptHash),'invalid native receipt');
  if(r.type==='refused'){save.run(r.receiptId,r.receiptHash,null,null,r.reason);refused++;continue}
  need(r.type==='transaction'&&key(r.signature,64)&&r.transaction?.slot===r.slot&&r.transaction.transaction?.signatures?.[0]===r.signature,'native identity mismatch');
  const s=json(ordered(r.transaction));insert.run(r.signature,r.slot,r.receiptId,r.receiptHash,sha(s),s);save.run(r.receiptId,r.receiptHash,r.signature,r.slot,'RETAINED');n++;tick(db,n);
 }need(h&&end&&end.nativeRows===n&&end.refused===refused&&end.receiptsScanned===h.throughInclusive-h.afterExclusive&&end.checkpointHash===h.checkpointHash,'native footer mismatch');db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e}
 return {...h,...end,type:'nativeScope'};
}
function loadRows(db,wallet){
 const q=db.prepare('SELECT record FROM trade WHERE wallet=? ORDER BY slot,signature,key'),launch=db.prepare('SELECT record,ambiguous FROM launch WHERE mint=?');
 const cache=new Map(),rows=[];
 for(const x of q.iterate(wallet)){const r=JSON.parse(x.record);
  if(!cache.has(r.mint)){const v=launch.get(r.mint);cache.set(r.mint,v&&!v.ambiguous?JSON.parse(v.record):null)}
  const v=cache.get(r.mint);
  if(v&&v.slot<=r.slot&&v.receivedAt<=r.receivedAt&&v.chainAt<=r.chainAt)r.launchEvidence={...v,source:'NATIVE_CREATE_EVENT'};
  rows.push(r);
 }
 return rows;
}
function buildNativeHistory(db,scope){
 // Each observed in-range signature gets an explicit missing-transaction
 // placeholder unless an independently retained raw receipt can bind it.
 db.prepare(`INSERT OR IGNORE INTO native_history SELECT wallet,signature,slot,'MISSING_TRANSACTION',json_object('wallet',wallet,'signature',signature,'slot',slot,'status','MISSING_TRANSACTION') FROM trade WHERE receipt>? AND receipt<=? GROUP BY wallet,signature,slot`).run(scope.afterExclusive,scope.throughInclusive);
 const observed=db.prepare('SELECT record FROM trade WHERE signature=? AND slot=? ORDER BY key');
 const known=db.prepare('SELECT 1 FROM wallet WHERE wallet=?');
 const save=db.prepare('INSERT INTO native_history VALUES(?,?,?,?,?) ON CONFLICT(wallet,signature,slot) DO UPDATE SET status=excluded.status,record=excluded.record');
 let n=0,errors=0;
 db.exec('BEGIN');try{for(const t of db.prepare('SELECT * FROM native_tx ORDER BY receipt').iterate()){
  const tx=JSON.parse(t.record),rows=observed.all(t.signature,t.slot).map(r=>JSON.parse(r.record)),wallets=new Set(rows.map(r=>r.wallet));
  for(const a of tx.transaction.message.accountKeys??[]){const k=typeof a==='string'?a:a?.pubkey;if(key(k)&&known.get(k))wallets.add(k)}
  for(const a of [...(tx.meta.preTokenBalances??[]),...(tx.meta.postTokenBalances??[])])if(key(a.owner)&&known.get(a.owner))wallets.add(a.owner);
  let decoded=null;try{if(!t.conflict)decoded=decodeTransactionEvents(tx)}catch(e){errors++;console.error('Native decode refused:',t.signature,String(e.message??e).slice(0,100))}
  for(const wallet of wallets){
   let evidence;
   if(t.conflict)evidence={wallet,signature:t.signature,slot:t.slot,status:'CONFLICTING_NATIVE_RECEIPTS'};
   else if(!decoded)evidence={wallet,signature:t.signature,slot:t.slot,status:'DERIVATION_ERROR',reason:'NATIVE_DECODE_FAILED'};
   else try{evidence=nativeRecord(tx,wallet,t.signature,t.slot,rows.filter(r=>r.wallet===wallet),decoded)}catch(e){errors++;evidence={wallet,signature:t.signature,slot:t.slot,status:'DERIVATION_ERROR',reason:String(e.message??e).slice(0,200)}}
   evidence.receiptId=t.receipt;evidence.receiptHash=t.hash;evidence.finalizedVerified=false;
   save.run(wallet,t.signature,t.slot,evidence.status,json(evidence));n++;
  }
 }db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
 db.exec('CREATE INDEX native_history_wallet_slot ON native_history(wallet,slot,signature)');
 return {derived:n,errors,uniqueNativeTransactions:db.prepare('SELECT count(*) n FROM native_tx').get().n,conflictingNativeTransactions:db.prepare('SELECT count(*) n FROM native_tx WHERE conflict=1').get().n,
  missingTransactions:db.prepare("SELECT count(*) n FROM native_history WHERE status='MISSING_TRANSACTION'").get().n};
}
function rawInventory(db){
 // Independent aggregation over persisted source rows, not profile outputs.
 const a={};for(const r of db.prepare('SELECT quote,side,base,amount FROM trade').iterate()){
  const k=r.quote+':'+r.side,x=a[k]??={events:0,base:0n,quote:0n};x.events++;x.base+=BigInt(r.base);x.quote+=BigInt(r.amount);
 }return Object.fromEntries(Object.entries(a).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,{events:x.events,base:String(x.base),quote:String(x.quote)}]));
}
function buildProfiles(db,h){
 const save=db.prepare('INSERT INTO profile VALUES(?,?,?,?)'),pos=db.prepare('INSERT INTO position VALUES(?,?,?,?)'),out=db.prepare('INSERT INTO outcome VALUES(?,?,?)'),mark=db.prepare('SELECT record,ambiguous FROM mark WHERE mint=? AND quote=?');
 const hist=db.prepare('SELECT record FROM native_history WHERE wallet=? ORDER BY slot,signature'),histCount=db.prepare('SELECT count(*) n FROM native_history WHERE wallet=?'),nativeSave=db.prepare('INSERT INTO native_profile VALUES(?,?)');
 const metrics={wallets:0,profiled:0,excluded:0,profiledEvents:0,excludedEvents:0,withIntervals:0,withHolding:0,withLaunchAge:0,withSizing:0,withPatterns:0,systematicCandidates:0,consistencySampleWallets:0,descriptiveEligible:0,rawMatchedSOL:0,rawMatchedUSDC:0,rawMarkedSOL:0,rawMarkedUSDC:0,nativeProfiled:0,nativeExcluded:0,directCashCandidates:0,mediatedCashCandidates:0,usdcCashCandidates:0,nativeMatchedSales:0,historyPartialRecords:0};
 const grouped={};
 db.exec('BEGIN');try{for(const w of db.prepare('SELECT * FROM wallet ORDER BY wallet').iterate()){
  metrics.wallets++;
  if(w.n>MAX_WALLET){save.run(w.wallet,'HISTORY_LIMIT_EXCLUDED',w.n,json({wallet:w.wallet,observations:w.n,reason:'PROFILE_ROW_BUDGET'}));metrics.excluded++;metrics.excludedEvents+=w.n;continue}
  const rows=loadRows(db,w.wallet);need(rows.length===w.n,'wallet membership mismatch');
  const marks={};for(const r of rows){const k=json([r.mint,r.quoteSymbol]);if(Object.hasOwn(marks,k))continue;const m=mark.get(r.mint,r.quoteSymbol);marks[k]=m?{...JSON.parse(m.record),ambiguous:!!m.ambiguous}:null}
  const p=profile(w.wallet,rows,marks,h.asOfMs);
  const {positions,outcomes,usdPositions,usdOutcomes,...summary}=p;
  for(const x of positions)pos.run(w.wallet,x.mint,x.quote,json(x));
  for(const x of outcomes)out.run(w.wallet,x.eventKey,json(x));
  // Full observed trade rows and exact raw outcomes are retained; USD
  // per-sale and position details remain reproducible from those inputs.
  summary.usdDetailCounts={positions:usdPositions.length,outcomes:usdOutcomes.length};
  save.run(w.wallet,'PROFILED_OBSERVED_SCOPE',w.n,json(summary));
  metrics.profiled++;metrics.profiledEvents+=w.n;
  const b=p.behavior,q=p.research.qualification;
  metrics.withIntervals+=Number(b.frequency.intervalSeconds.samples>0);metrics.withHolding+=Number(b.holding.samples>0);metrics.withLaunchAge+=Number(b.entryTiming.samples>0);
  metrics.withSizing+=Number(b.fixedSizing.byQuote.length>0);metrics.withPatterns+=Number(b.patterns.sideTransitions>0);
  metrics.systematicCandidates+=Number(p.research.systematic);metrics.consistencySampleWallets+=Number(q.gates.sample&&q.gates.diversity);metrics.descriptiveEligible+=Number(Object.values(q.gates).every(Boolean));
  for(const sym of ['SOL','USDC']){metrics['rawMatched'+sym]+=p.rawLedger.byQuote[sym]?.matched??0;metrics['rawMarked'+sym]+=p.rawLedger.byQuote[sym]?.markedPositions??0}
  for(const [sym,f] of Object.entries(p.rawFlows))for(const side of ['buy','sell']){const k=sym+':'+side,x=grouped[k]??={events:0,base:0n,quote:0n};x.events+=f[side+'Count'];x.base+=BigInt(f[side+'Base']);x.quote+=BigInt(f[side+'Quote'])}
  const hc=histCount.get(w.wallet).n;
  if(hc>MAX_WALLET){metrics.nativeExcluded++;continue}
  if(hc){
   const records=hist.all(w.wallet).map(r=>JSON.parse(r.record));const np=nativeProfile(records);
   nativeSave.run(w.wallet,json(np));metrics.nativeProfiled++;metrics.nativeMatchedSales+=np.matchedSales;metrics.historyPartialRecords+=np.partialTransactions;
   for(const r of records){metrics.directCashCandidates+=Number(r.trade?.executionMode==='DIRECT'&&r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE');metrics.mediatedCashCandidates+=Number(r.mediated?.qualified===true&&r.trade?.executionMode==='PROGRAM_MEDIATED');metrics.usdcCashCandidates+=Number(!!r.usdcAccountFlow)}
  }
  if(metrics.profiled%10000===0)console.error('Profiled wallets:',metrics.profiled);
 }db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
 const profileFlows=Object.fromEntries(Object.entries(grouped).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,{events:x.events,base:String(x.base),quote:String(x.quote)}]));
 return {metrics,profileFlows};
}
function verifyRoot(root){
 const report=read(path.join(root,'report.json'));need(report.version===VERSION,'research version mismatch');
 for(const [name,hash] of Object.entries(report.artifactSha256)){need(fileSha(path.join(root,name))===hash,'research artifact hash mismatch: '+name)}
 return report;
}
function cohortFor(db,h){
 const wallets=db.prepare('SELECT wallet,n FROM wallet WHERE n BETWEEN 2 AND ? ORDER BY n DESC,wallet LIMIT ?').all(MAX_WALLET,COHORT_SIZE).map(w=>({wallet:w.wallet,observations:w.n}));
 need(wallets.length>0,'no eligible forward cohort');const selectedAt=Date.now();
 return {version:VERSION,cursor:h.cursor,checkpointHash:h.checkpointHash,cutoffSlot:h.maxSlot,selectedAt,deadlineAt:selectedAt+7*86400000,selection:'FIXED_TOP_OBSERVED_ACTIVITY_NOT_PROFIT_RANKING',wallets};
}
function evaluateForward(db,h,baseline,cohort){
 const old=open(path.join(baseline,'wallet.sqlite'),true),save=db.prepare('INSERT INTO forward VALUES(?,?)');
 const prior=old.prepare('SELECT DISTINCT mint FROM trade WHERE wallet=?'),counts=db.prepare('SELECT n FROM wallet WHERE wallet=?');
 let events=0,mints=0,matched=0,observed=0,excluded=0;
 try{for(const w of cohort.wallets){const n=counts.get(w.wallet)?.n??0;
  if(n>MAX_WALLET){excluded++;save.run(w.wallet,json({status:'PROFILE_ROW_BUDGET_EXCLUDED'}));continue}
  const f=forwardWindow(loadRows(db,w.wallet),cohort,prior.all(w.wallet).map(r=>r.mint),h.asOfMs);
  events+=f.futureEvents;mints+=f.distinctNewMints;matched+=f.matchedNewMints;observed+=Number(f.futureEvents>0);save.run(w.wallet,json(f));
 }}finally{old.close()}
 return {cohortSize:cohort.wallets.length,observedWallets:observed,futureEvents:events,distinctWalletMintPairs:mints,matchedWalletMintPairs:matched,excludedWallets:excluded,cohortHash:sha(json(ordered(cohort))),statisticalEdgeVerified:false};
}
async function capture(o){
 const source=fs.realpathSync(o.directory),root=newRoot(o.root,source),bin=path.resolve(o.binary??DEFAULT_BIN);
 const baseline=o.baseline?fs.realpathSync(o.baseline):null,prior=baseline?verifyRoot(baseline):null,cohort=baseline?read(path.join(baseline,'cohort.json')):null;
 const projectionFile=path.join(root,'projection.ndjson'),nativeFile=path.join(root,'native.ndjson'),dbFile=path.join(root,'wallet.sqlite');
 const max=int(o['max-trades']??10000000,1,20000000);
 const disk=fs.statfsSync(root,{bigint:true});need(disk.bavail*disk.bsize>=5n*1024n**3n,'at least 5 GiB free research disk required (actual requirement scales with data)');
 const implementationSha256=Object.fromEntries([bin,...['category5-wallet.mjs','category5-raw-fifo.mjs','wallet-accounting.mjs','wallet-fingerprint.mjs','wallet-discovery.mjs','wallet-history-accounting.mjs','wallet-history-mediated.mjs','wallet-reconcile.mjs','native-decoder.mjs','native-schema.mjs'].map(n=>path.resolve(HERE,'../mi',n)),fileURLToPath(import.meta.url)].map(p=>[path.basename(p),fileSha(p)]));
 if(prior)need(json(ordered(prior.implementationSha256))===json(ordered(implementationSha256)),'implementation differs from frozen baseline');
 console.error('A: freezing Rust canonical trade projection');
 run(bin,['snapshot',source,max,...(prior?[prior.snapshot.cursor,prior.snapshot.checkpointHash]:[])],projectionFile);
 const db=open(dbFile);let result;
 try{
 db.exec('PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;PRAGMA temp_store=FILE;'+schema);
 const h=await importProjection(db,projectionFile);
 if(prior)need(h.source===prior.snapshot.source&&h.cursor>=prior.snapshot.cursor&&cohort.cursor===prior.snapshot.cursor&&cohort.checkpointHash===prior.snapshot.checkpointHash,'forward source mismatch');
 const through=o['native-through']?int(o['native-through'],1,h.cursor):h.cursor,hash=through===h.cursor?h.checkpointHash:o['native-hash'];
 need(typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash),'explicit historical cutoff hash required');
 const span=int(o['native-span']??500000,1,1000000),after=Math.max(0,through-span);
 console.error('A: reading bounded native evidence',after,through);
 run(bin,['native',source,after,through,hash],nativeFile);
 const scope=await importNative(db,nativeFile,h),native=buildNativeHistory(db,scope);
 console.error('B/C: wallet features, raw FIFO and native cash-flow evidence');
 const inventory=rawInventory(db),p=buildProfiles(db,h);
 const population=db.prepare('SELECT count(*) wallets,coalesce(sum(n),0) events FROM wallet').get();
 const integrity={sourceRowsExact:population.events===h.canonicalRows&&p.metrics.profiledEvents+p.metrics.excludedEvents===h.canonicalRows,walletPartitionExact:population.wallets===p.metrics.profiled+p.metrics.excluded,
  allProfileRawFlowsExact:p.metrics.excluded===0&&json(inventory)===json(p.profileFlows),sqliteQuickCheck:db.prepare('PRAGMA quick_check').get().quick_check==='ok',nativeDerivationErrors:native.errors===0,nativeReceiptConflicts:native.conflictingNativeTransactions===0};
 console.error('D: prospective cohort');
 const frozen=cohort??cohortFor(db,h);
 write(path.join(root,'cohort.json'),frozen);
 const forward=baseline?evaluateForward(db,h,baseline,frozen):null;
 result={version:VERSION,phase:'RUST.5-INTEGRATED-WALLET-EVIDENCE',snapshot:h,nativeScope:scope,native,inventory,metrics:p.metrics,integrity,forward,implementationSha256,baseline:baseline??null,
  scope:'ALL_RETAINED_CANONICAL_TRADES_WITH_BOUNDED_NATIVE_TRANSACTION_EVIDENCE',coverageComplete:false,inventoryVerified:false,netProfitVerified:false,executionReady:false,statisticalEdgeVerified:false,rpcRequests:0,productionDataModified:false};
 }finally{db.close()}
 result.artifactSha256=Object.fromEntries(['projection.ndjson','native.ndjson','wallet.sqlite','cohort.json'].map(n=>[n,fileSha(path.join(root,n))]));
 write(path.join(root,'report.json'),result);console.log(JSON.stringify({...result,report:path.join(root,'report.json')},null,2));return result;
}
function prefixParity(oldRoot,newRoot){
 const a=open(path.join(oldRoot,'wallet.sqlite'),true),b=open(path.join(newRoot,'wallet.sqlite'),true);
 let checked=0,missing=0,changed=0,added=0;
 try{
  const sql='SELECT key,wallet,mint,quote,side,signature,slot,receipt,chain,received,base,amount,record FROM trade ORDER BY key';
  const aa=a.prepare(sql).iterate()[Symbol.iterator](),bb=b.prepare(sql).iterate()[Symbol.iterator]();
  let x=aa.next(),y=bb.next();
  while(!x.done||!y.done){
   if(x.done||!y.done&&y.value.key<x.value.key){added++;y=bb.next();continue}
   if(y.done||x.value.key<y.value.key){missing++;x=aa.next();continue}
   checked++;if(json(x.value)!==json(y.value))changed++;x=aa.next();y=bb.next();
  }
 }finally{a.close();b.close()}
 return {checked,missing,changed,added,passed:missing===0&&changed===0&&checked>0};
}
function accept(o){
 const oldRoot=fs.realpathSync(o.baseline),newRoot=fs.realpathSync(o.follow),a=verifyRoot(oldRoot),b=verifyRoot(newRoot),p=prefixParity(oldRoot,newRoot),m=a.metrics,n=a.native;
 need(b.baseline===oldRoot&&b.forward&&b.snapshot.source===a.snapshot.source&&b.snapshot.cursor>=a.snapshot.cursor&&a.snapshot.asOfMs<=b.snapshot.asOfMs,'forward provenance mismatch');
 const frozen=read(path.join(oldRoot,'cohort.json'));need(b.forward.cohortHash===sha(json(ordered(frozen))),'cohort changed');
 need(json(ordered(a.implementationSha256))===json(ordered(b.implementationSha256)),'baseline/follow implementation mismatch');
 const baseIntegrity=Object.values(a.integrity).every(Boolean),liveIntegrity=Object.values(b.integrity).every(Boolean);
 const checks={
  '5.1_walletDiscovery':a.integrity.sourceRowsExact&&a.integrity.walletPartitionExact&&m.wallets>0,
  '5.2_historicalReconstruction':a.integrity.allProfileRawFlowsExact&&m.profiled===m.wallets&&m.nativeProfiled>0&&n.derived>0&&m.nativeExcluded===0&&a.integrity.nativeDerivationErrors,
  '5.3_behavioralFingerprinting':m.withPatterns>0&&m.withSizing>0,
  '5.4_frequencyAndHolding':m.withIntervals>0&&m.withHolding>0,
  '5.5_entryAndExit':m.withLaunchAge>0&&m.withHolding>0,
  '5.6_positionSizing':a.integrity.allProfileRawFlowsExact&&m.withSizing>0,
  '5.7_profitabilityReconstruction':m.rawMatchedSOL>0&&m.rawMatchedUSDC>0&&m.nativeMatchedSales>0&&m.usdcCashCandidates>0&&m.rawMarkedSOL>0&&m.rawMarkedUSDC>0,
  '5.8_systematicTraderEvidence':m.systematicCandidates>0,
  '5.9_programMediatedTrades':m.directCashCandidates>0&&m.mediatedCashCandidates>0,
  '5.10_performanceConsistency':m.consistencySampleWallets>0,
  '5.11_forwardMonitoring':p.passed&&p.added>0&&b.snapshot.cursor>a.snapshot.cursor&&b.forward.observedWallets>0&&b.forward.futureEvents>0&&b.forward.excludedWallets===0
 };
 const supported=baseIntegrity&&liveIntegrity&&Object.values(checks).every(Boolean);
 const report={phase:'RUST.5-INTEGRATED-ACCEPTANCE',version:VERSION,baseline:oldRoot,follow:newRoot,baselineReportSha256:fileSha(path.join(oldRoot,'report.json')),followReportSha256:fileSha(path.join(newRoot,'report.json')),
  baselineIntegrity:baseIntegrity,followIntegrity:liveIntegrity,immutablePrefix:p,checks,passedChecks:Object.values(checks).filter(Boolean).length,totalChecks:11,
  supportedResearchSmokePassed:supported,category5Green:false,coverageComplete:false,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,executionReady:false,rpcRequests:0,
  limitations:['This verifies implemented supported observations and live progression, not complete wallet/owned-account history or independently qualified full wallet economics.',
    'Canonical event FIFO is conditional gross quote flow, not spendable balance; missing transfers, unknown opening inventory, same-slot ordering and capture gaps remain. USDC native account flow is a separate candidate, not net profit.',
    'Legacy isolated SOL/mediated cash-flow candidates are deliberately conservative. No owner clustering or automation classification is verified.',
    'Forward fixed-window observations are not evidence of a validated statistical edge. Category 4 strict LP anchoring remains open.',
    'Independent historical and prospective qualification must still close missing native coverage and validate results against retained raw evidence; do not promote category5Green from smoke flags.']};
 const dest=path.resolve(o.output);need(!fs.existsSync(dest)&&!dest.startsWith(oldRoot+path.sep+'wallet.sqlite')&&!dest.startsWith(newRoot+path.sep+'wallet.sqlite'),'new acceptance report required');write(dest,report);console.log(JSON.stringify(report,null,2));if(!supported)process.exitCode=1;
}
const [command,...args]=process.argv.slice(2),o=opts(args);
const allowed={capture:['directory','root','baseline','binary','max-trades','native-through','native-hash','native-span'],accept:['baseline','follow','output'],watch:['directory','root','baseline','binary','max-trades','native-span','iterations','interval-seconds']};
need(allowed[command]&&Object.keys(o).every(k=>allowed[command].includes(k)),'unknown command or option');
try{if(command==='capture')await capture(o);else if(command==='accept')accept(o);else if(command==='watch'){
 const count=int(o.iterations??2,1,100),seconds=int(o['interval-seconds']??60,10,86400);need(o.baseline,'watch requires frozen baseline');const parent=fs.realpathSync(o.root);
 for(let i=0;i<count;i++){if(i)await new Promise(r=>setTimeout(r,seconds*1000));await capture({...o,root:path.join(parent,'follow-'+Date.now()+'-'+i)})}
 }else throw Error('usage: category5-wallet.mjs capture --directory DIR --root NEW_DIR [--baseline ROOT] [--native-span N] | accept --baseline ROOT --follow ROOT --output NEW_JSON | watch --directory DIR --baseline ROOT --root EXISTING_PARENT --iterations N --interval-seconds N');
}catch(e){console.error(e.stack??e);process.exitCode=1}
