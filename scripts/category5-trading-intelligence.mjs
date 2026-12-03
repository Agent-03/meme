#!/usr/bin/env node
// Read-only canonical checkpoint + frozen compressed profile index. No new raw DB.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {createGzip,createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {VERSION,POLICY,walletQuality,observeWindow} from '../mi/wallet-trading-intelligence.mjs';
const need=(x,m)=>{if(!x)throw Error(m)};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fileHash(p){const h=createHash('sha256');for await(const b of fs.createReadStream(p))h.update(b);return h.digest('hex')}
const write=(p,o)=>fs.writeFileSync(p,JSON.stringify(o,null,2)+'\n',{flag:'wx',mode:0o600});
function int(s,min,max){const n=Number(s);need(Number.isSafeInteger(n)&&n>=min&&n<=max,'invalid numeric option');return n}
function newRoot(root,protectedPaths){const p=path.resolve(root),parent=fs.realpathSync(path.dirname(p));need(!fs.existsSync(p)&&protectedPaths.every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external research directory required');fs.mkdirSync(p,{mode:0o700});return p}
async function* lines(p){const input=fs.createReadStream(p),gz=createGunzip();const done=pipeline(input,gz);done.catch(()=>{});try{for await(const l of readline.createInterface({input:gz,crlfDelay:Infinity}))yield JSON.parse(l);await done}finally{input.destroy();gz.destroy();await done.catch(()=>{})}}
async function build(baseArg,completionArg,rootArg){
 const base=fs.realpathSync(baseArg),r=read(path.join(base,'report.json')),cohort=fs.readFileSync(path.join(base,'cohort.json')),completionBytes=fs.readFileSync(completionArg),c=JSON.parse(completionBytes);
 need(r.version==='RUST-CATEGORY5-STREAM-2'&&!r.baseline&&r.integrity?.canonicalPopulationExact&&r.integrity?.walletPartitionExact&&r.integrity?.independentRawFlowsExact&&r.integrity?.profileRawFlowsExact&&hash(cohort)===r.artifactSha256?.['cohort.json'],'invalid original baseline');
 need(c.version==='CATEGORY5-COMPLETION-READINESS-2'&&c.ancestry?.cohortSha256===hash(cohort)&&c.acceptance?.frozenHistoricalEvidence===true&&c.replayedInventoryWallets===63&&c.wallets?.length===63&&c.slotWindow.upper<=r.snapshot.maxSlot,'invalid historical native completion scope');
 const cohortWallets=new Set(JSON.parse(cohort).wallets.map(w=>w.wallet)),strict=new Map(c.wallets.map(w=>[w.wallet,w]));need(strict.size===63&&[...strict.keys()].every(w=>cohortWallets.has(w)),'native cohort mismatch');
 const input=path.join(base,'wallet-profiles.ndjson.gz');need(await fileHash(input)===r.artifactSha256['wallet-profiles.ndjson.gz'],'profile hash mismatch');
 const root=newRoot(rootArg,[base,path.dirname(r.snapshot.source)]),out=path.join(root,'quality.ndjson.gz'),gz=createGzip({level:3}),done=pipeline(gz,fs.createWriteStream(out,{flags:'wx',mode:0o600}));done.catch(()=>{});
 const seen=new Set(),tiers={},counts={wallets:0,observations:0,nativeSupplementWallets:0};let previous=null;
 try{for await(const p of lines(input)){
  need(typeof p.wallet==='string'&&!seen.has(p.wallet),'duplicate wallet profile');seen.add(p.wallet);
  const q=walletQuality(p,strict.get(p.wallet));counts.wallets++;counts.observations+=p.observations;counts.nativeSupplementWallets+=Number(!!q.nativeEvidence);
  for(const [quote,x] of Object.entries(q.quotes)){const k=quote+':'+x.tier;tiers[k]=(tiers[k]??0)+1}
  if(!gz.write(JSON.stringify(q)+'\n'))await once(gz,'drain');
  if(counts.wallets%50000===0)console.error('quality profiles:',counts.wallets);
 }gz.end();await done}catch(e){gz.destroy();await done.catch(()=>{});throw e}
 need(counts.wallets===r.metrics.walletCount&&counts.observations===r.metrics.seenCount&&counts.nativeSupplementWallets===strict.size,'quality population mismatch');
 const report={version:VERSION,scope:'FROZEN_OBSERVED_WALLET_QUALITY_NOT_VERIFIED_SKILL',baseline:base,baselineReportSha256:hash(fs.readFileSync(path.join(base,'report.json'))),cohortSha256:hash(cohort),baselineProfileSha256:r.artifactSha256['wallet-profiles.ndjson.gz'],nativeCompletion:path.resolve(completionArg),nativeCompletionSha256:hash(completionBytes),snapshot:r.snapshot,createdAtMs:Date.now(),policy:POLICY,counts,tiers,qualitySha256:await fileHash(out),netProfitVerified:false,statisticalEdgeVerified:false,rpcRequests:0};
 write(path.join(root,'report.json'),report);console.log(JSON.stringify(report,null,2));
}
async function snapshot(sourceArg,indexArg,rootArg,widthText='256'){
 const source=fs.realpathSync(sourceArg),index=fs.realpathSync(indexArg),r=read(path.join(index,'report.json')),width=int(widthText,16,2000);
 need(r.version===VERSION&&JSON.stringify(r.policy)===JSON.stringify(POLICY)&&r.snapshot.source===path.join(source,'meme-rust-v1.sqlite'),'index source/policy mismatch');
 const input=path.join(index,'quality.ndjson.gz');need(await fileHash(input)===r.qualitySha256,'quality index hash mismatch');
 const db=new DatabaseSync(path.join(source,'meme-token-v1.sqlite'),{readOnly:true});let checkpoint,upper,lower,rows=[];
 try{db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
 checkpoint=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
 need(checkpoint.source===r.snapshot.source&&checkpoint.cursor>r.snapshot.cursor,'source has not advanced');
 upper=db.prepare('SELECT max(slot) AS slot FROM trade WHERE receipt_id<=?').get(checkpoint.cursor).slot;lower=upper-width+1;
 need(Number.isSafeInteger(upper)&&lower>r.snapshot.maxSlot,'window overlaps quality training data');
 const q=db.prepare("SELECT t.wallet,t.mint,t.side,t.slot,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,t.receipt_id AS tradeReceipt,e.signature,e.state,e.receipt_id AS eventReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.slot BETWEEN ? AND ? AND t.receipt_id<=?");
 for(const x of q.iterate(lower,upper,checkpoint.cursor)){need(rows.length<200000&&x.state==='TRADE'&&x.eventReceipt===x.tradeReceipt&&x.eventSlot===x.slot&&typeof x.signature==='string','invalid or oversized market window');rows.push(x)}
 db.exec('COMMIT');
 }finally{db.close()}
 need(rows.length>0,'empty market window');
 const active=new Set(rows.map(x=>x.wallet)),profiles=new Map();let scanned=0;
 for await(const p of lines(input)){scanned++;if(active.has(p.wallet)){need(!profiles.has(p.wallet),'duplicate active profile');profiles.set(p.wallet,p)}}
 need(scanned===r.counts.wallets,'quality index population mismatch');
 const x=observeWindow(rows,profiles,{lower,upper}),root=newRoot(rootArg,[source,index,r.baseline]);
 const top=x.tokens.filter(t=>t.convergenceCandidate).sort((a,b)=>b.distinctTransactionCandidateAddresses-a.distinctTransactionCandidateAddresses||a.mint.localeCompare(b.mint)).slice(0,20).map(({members,...t})=>({...t,members:members.filter(m=>m.quality==='OBSERVED_POSITIVE_CANDIDATE').slice(0,20)}));
 const report={version:VERSION,scope:'RECENT_CANONICAL_FLOW_CHECKPOINT_NOT_LIVE_TRADING_SIGNAL',createdAtMs:Date.now(),qualityIndex:index,qualityReportSha256:hash(fs.readFileSync(path.join(index,'report.json'))),checkpoint,qualityCreatedAtMs:r.createdAtMs,qualityAvailableBeforeWindowUnverified:true,slotWindow:x.slotWindow,events:x.events,rawFlows:x.rawFlows,activeAddresses:active.size,knownProfiles:profiles.size,unknownProfiles:active.size-profiles.size,tokenQuoteGroups:x.tokens.length,convergenceCandidates:x.tokens.filter(t=>t.convergenceCandidate).length,topCandidates:top,coverageComplete:false,independentOwnershipVerified:false,capitalBalanceVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,executionReady:false,rpcRequests:0,limitations:['Observed event quote flows, not wallet balance or execution-ready cash. Same quote only; no SOL/USDC aggregation.','Quality is frozen historical observed gross FIFO, separate from narrow native accounting. Unknown and ambiguous sales remain in denominator. No claim of verified skill.','Candidate convergence counts addresses after shared-transaction exclusion, not independent beneficial owners. No price-impact or causal-return claim.','Recent canonical slot window may be stale or incomplete; this is a read-only checkpoint, not a continuous subscription.']};
 write(path.join(root,'token-flows.json'),x.tokens);write(path.join(root,'active-wallet-quality.json'),[...profiles.values()]);report.artifactSha256={'token-flows.json':await fileHash(path.join(root,'token-flows.json')),'active-wallet-quality.json':await fileHash(path.join(root,'active-wallet-quality.json'))};write(path.join(root,'report.json'),report);console.log(JSON.stringify(report,null,2));
}
const [cmd,...args]=process.argv.slice(2);
try{if(cmd==='build'&&args.length===3)await build(...args);else if(cmd==='snapshot'&&args.length>=3&&args.length<=4)await snapshot(...args);else throw Error('usage: category5-trading-intelligence.mjs build BASE COMPLETION NEW_INDEX | snapshot DIRECTORY INDEX NEW_REPORT [SLOTS=256]')}catch(e){console.error(e.stack??e);process.exitCode=1}
