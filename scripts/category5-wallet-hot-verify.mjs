#!/usr/bin/env node
// Independent JS reference. No source writes or RPC. Full seed parity; bounded
// changed-wallet sample after live run. Raw values remain decimal strings.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {DatabaseSync} from 'node:sqlite';
import {rawFifo} from '../mi/category5-raw-fifo.mjs';
import {walletQuality} from '../mi/wallet-trading-intelligence.mjs';
import {flows} from '../mi/category5-wallet.mjs';
const VERSION='RUST-WALLET-HOT-SHADOW-1';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fileHash(p){const h=createHash('sha256');for await(const b of fs.createReadStream(p))h.update(b);return h.digest('hex')}
const need=(x,m)=>{if(!x)throw Error(m)};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
async function* gzipRows(p){
 const input=fs.createReadStream(p),gz=createGunzip(),done=pipeline(input,gz);done.catch(()=>{});
 try{for await(const l of readline.createInterface({input:gz,crlfDelay:Infinity}))yield JSON.parse(l);await done}finally{input.destroy();gz.destroy();await done.catch(()=>{})}
}
async function* rustRows(dir,root,sample){
 const binary=path.resolve('target/release/meme-wallet-hot'),child=spawn(binary,['export',dir,root,String(sample)],{stdio:['ignore','pipe','inherit']});
 const done=new Promise(resolve=>{child.once('error',e=>resolve({error:e}));child.once('close',(code,signal)=>resolve({code,signal}))});
 try{for await(const l of readline.createInterface({input:child.stdout,crlfDelay:Infinity}))yield JSON.parse(l);const x=await done;need(x.code===0,'Rust export failed '+(x.error?.message??x.signal??x.code))}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await done}
}
const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,o[k]]));
const positionKeys=['mint','quote','status','remainingRaw','openBasisRaw','unmatchedDisposalRaw','resets','matchedSales'];
const outcomeKeys=['mint','quote','slot','eventKey','costRaw','proceedsRaw','pnlRaw','holdingMs'];
const qualityKeys=['buyEvents','sellEvents','buyTurnoverRaw','sellTurnoverRaw','meanBuyEventRaw','matchedSales','unmatchedOrAmbiguousSales','matchedMints','matchedCostRaw','matchedProceedsRaw','conditionalGrossPnlRaw','positiveMints','earlyMatched','lateMatched','earlyPnlRaw','latePnlRaw','gates','tier'];
const sortPos=a=>a.map(x=>pick(x,positionKeys)).sort((a,b)=>JSON.stringify([a.mint,a.quote]).localeCompare(JSON.stringify([b.mint,b.quote])));
const sortOut=a=>a.map(x=>pick(x,outcomeKeys)).sort((a,b)=>a.eventKey.localeCompare(b.eventKey));
function compareQuality(a,b){
 assert.equal(a.wallet,b.wallet);assert.equal(a.observations,b.observations);assert.equal(a.excludedRole,b.excludedRole);
 assert.deepEqual(Object.keys(a.quotes).sort(),Object.keys(b.quotes).sort());
 for(const q of Object.keys(b.quotes))assert.deepEqual(pick(a.quotes[q],qualityKeys),pick(b.quotes[q],qualityKeys),'quality '+a.wallet+' '+q);
}
function compare(r,p,q){
 assert.equal(r.wallet,p.wallet);assert.equal(r.observations,p.observations);
 assert.deepEqual(r.rawFlows,p.rawFlows,'flows '+r.wallet);
 assert.deepEqual(sortPos(r.positions),sortPos(p.positions),'positions '+r.wallet);
 assert.deepEqual(sortOut(r.outcomes),sortOut(p.outcomes),'outcomes '+r.wallet);
 compareQuality(r.quality,q);if(r.qualityCurrent)compareQuality(r.storedQuality,q);
}
function publish(root,name,report){
 const p=path.join(root,name),b=JSON.stringify(report,null,2)+'\n',fd=fs.openSync(p,'wx',0o600);
 try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 const d=fs.openSync(root,'r');try{fs.fsyncSync(d)}finally{fs.closeSync(d)}
}
async function seed(dir,index,root){
 const bytes=fs.readFileSync(path.join(index,'report.json')),q=JSON.parse(bytes),base=fs.realpathSync(q.baseline),bbytes=fs.readFileSync(path.join(base,'report.json')),b=JSON.parse(bbytes);
 need(sha(bbytes)===q.baselineReportSha256&&JSON.stringify(b.snapshot)===JSON.stringify(q.snapshot)&&b.integrity?.canonicalPopulationExact&&b.integrity?.profileRawFlowsExact,'invalid reference ancestry');
 const pp=path.join(base,'wallet-profiles.ndjson.gz'),qp=path.join(index,'quality.ndjson.gz');
 need(await fileHash(pp)===q.baselineProfileSha256&&q.baselineProfileSha256===b.artifactSha256['wallet-profiles.ndjson.gz']&&await fileHash(qp)===q.qualitySha256,'reference hash mismatch');
 const pi=gzipRows(pp)[Symbol.asyncIterator](),qi=gzipRows(qp)[Symbol.asyncIterator]();let header=null,end=null,n=0,events=0,matched=0;
 try{for await(const r of rustRows(dir,root,0)){
  if(r.type==='header'){need(!header&&r.version===VERSION&&r.rowid===q.snapshot.canonicalRowid&&r.seedRowid===r.rowid&&r.seedReportSha256===sha(bytes),'seed identity mismatch');header=r;continue}
  need(header&&!end,'unexpected export record');if(r.type==='end'){end=r;continue}
  need(r.type==='wallet'&&r.qualityCurrent,'seed quality unavailable');const p=await pi.next(),x=await qi.next();need(!p.done&&!x.done,'extra Rust wallet');
  compare(r,p.value,x.value);n++;events+=r.observations;matched+=r.outcomes.length;
  if(n%50000===0)console.error('reference wallets checked:',n);
 }need((await pi.next()).done&&(await qi.next()).done,'missing Rust wallets')}finally{await pi.return();await qi.return()}
 need(header&&end&&n===end.wallets&&n===q.counts.wallets&&events===end.events&&events===header.events&&events===q.counts.observations,'seed parity population mismatch');
 const report={version:VERSION,scope:'FULL_FROZEN_SEED_REFERENCE_PARITY',passed:true,seedReportSha256:sha(bytes),rowid:header.rowid,wallets:n,events,matchedOutcomes:matched,exactFlows:true,exactOpenBasis:true,exactConditionalOutcomes:true,exactQualityGates:true,netProfitVerified:false,executionReady:false};
 publish(root,'seed-parity.json',report);console.log(JSON.stringify(report,null,2));
}
async function current(dir,index,root,sample){
 const bytes=fs.readFileSync(path.join(index,'report.json')),expected=sha(bytes),gate=read(path.join(root,'seed-parity.json'));need(gate.passed===true&&gate.seedReportSha256===expected,'missing seed parity gate');
 let header=null,end=null,rs=[];
 for await(const r of rustRows(dir,root,sample)){if(r.type==='header'){need(!header&&r.version===VERSION&&r.seedReportSha256===expected,'current export identity mismatch');header=r}else if(r.type==='end'){need(!end,'duplicate footer');end=r}else{need(header&&!end&&r.type==='wallet'&&rs.length<sample,'invalid sample export');rs.push(r)}}
 need(header&&end&&rs.length===end.wallets&&rs.length>0&&new Set(rs.map(x=>x.wallet)).size===rs.length,'sample membership mismatch');
 const db=new DatabaseSync(path.join(dir,'meme-token-v1.sqlite'),{readOnly:true});let sourceRows=0;const by=new Map(rs.map(x=>[x.wallet,[]]));
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
  const c=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();need(c.cursor>=header.cursor&&(c.cursor!==header.cursor||c.hash===header.checkpointHash)&&c.source===path.join(dir,'meme-rust-v1.sqlite'),'source checkpoint regressed');
  const q=db.prepare('SELECT t.wallet,t.mint,t.quote_symbol AS quoteSymbol,t.side,t.slot,t.chain_at AS chainAt,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.key AS eventKey,t.receipt_id AS receiptId,e.state,e.receipt_id AS eventReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.rowid<=? AND t.wallet IN ('+rs.map(()=>'?').join(',')+')');
  for(const r of q.iterate(header.rowid,...rs.map(x=>x.wallet))){need(++sourceRows<=1500000&&r.state==='TRADE'&&r.receiptId<=header.cursor&&r.eventReceipt===r.receiptId&&r.eventSlot===r.slot,'invalid or oversized reference sample');by.get(r.wallet).push(r)}
  db.exec('COMMIT');
 }finally{db.close()}
 let checked=0,dirty=0,stale=0,matched=0,cleanEvents=0;
 for(const r of rs){
  const rows=by.get(r.wallet);need(rows.length===r.observations,'sample wallet population mismatch');
  assert.deepEqual(r.rawFlows,flows(rows),'sample full wallet flow mismatch');
  const pending=new Set(r.positions.filter(p=>p.status==='LATE_REPAIR_PENDING').map(p=>JSON.stringify([p.mint,p.quote])));dirty+=pending.size;stale+=Number(!r.qualityCurrent);
  const clean=rows.filter(x=>!pending.has(JSON.stringify([x.mint,x.quoteSymbol]))),l=rawFifo(clean);
  assert.deepEqual(sortPos(r.positions.filter(p=>p.status!=='LATE_REPAIR_PENDING')),sortPos(l.positions),'sample positions '+r.wallet);
  assert.deepEqual(sortOut(r.outcomes),sortOut(l.outcomes),'sample outcomes '+r.wallet);matched+=l.outcomes.length;cleanEvents+=clean.length;
  if(!pending.size){const p={wallet:r.wallet,observations:rows.length,rawFlows:flows(rows),rawLedger:l,outcomes:l.outcomes};const strict=r.quality.excludedRole==='OBSERVED_INTERMEDIARY_EXCLUDED'?{labels:['OBSERVED_INTERMEDIARY_ACTIVITY']}:null;const q=walletQuality(p,strict);compareQuality(r.quality,q);if(r.qualityCurrent)compareQuality(r.storedQuality,q);checked++;}
 }
 const report={version:VERSION,scope:'BOUNDED_MOST_RECENTLY_CHANGED_WALLET_REFERENCE_REPLAY',passed:dirty===0&&stale===0&&checked===rs.length,rowid:header.rowid,sampleWallets:rs.length,sourceRows,cleanEvents,matchedOutcomes:matched,exactCleanFlowsPositionsOutcomes:true,qualityComparedWallets:checked,dirtyGroups:dirty,staleQualityWallets:stale,fullLivePopulationParity:false,netProfitVerified:false,executionReady:false};
 const name='current-parity-'+Date.now()+'.json';publish(root,name,report);console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=2;
}
const [cmd,source,index,root,n='32']=process.argv.slice(2);
try{need(['seed','current'].includes(cmd)&&source&&index&&root,'usage: category5-wallet-hot-verify.mjs seed|current DIRECTORY INDEX ROOT [SAMPLE=32]');const dir=fs.realpathSync(source),i=fs.realpathSync(index),r=fs.realpathSync(root);if(cmd==='seed')await seed(dir,i,r);else{const sample=Number(n);need(Number.isSafeInteger(sample)&&sample>=1&&sample<=128,'invalid sample');await current(dir,i,r,sample)}}catch(e){console.error(e.stack??e);process.exitCode=1}
