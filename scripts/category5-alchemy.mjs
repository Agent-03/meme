#!/usr/bin/env node
// Category 5 independent finalized address history, bounded and read-only to the live source.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {mergeV15Basis} from '../mi/wallet-v15-basis.mjs';
import {category5Completion,applyReplayedBasis} from '../mi/wallet-category5-completion.mjs';
import {replayAccountState} from '../mi/wallet-account-state.mjs';
import {complexEconomics} from '../mi/wallet-complex-economics.mjs';
import {transactionFlow} from '../mi/wallet-transaction-flow.mjs';
import {passThroughSell} from '../mi/wallet-routing-research.mjs';
import {qualificationShape,groupQualification} from '../mi/wallet-qualification-research.mjs';
import {behaviorResearch} from '../mi/wallet-behavior-research.mjs';
import {need,key,nativeRecord,nativeProfile} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
import {RECIPIENT_REGISTRY_VERSION,RECIPIENT_REGISTRY,documentedRecipient,summarizeRecipients} from '../mi/wallet-payment-recipients.mjs';
import {replayAccountInventory,INVENTORY_VERSION,externalPaymentEvidence,replayExternalPaymentSensitivity,compareTargetPaymentRecovery} from '../mi/wallet-account-inventory.mjs';

const VERSION='CATEGORY5-ALCHEMY-1',CU=100,MAX_BODY=32*1024*1024;
const MAYHEM_VAULT='BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s';
const ROLE_VERSION='CATEGORY5-ROLE-1',BACKFILL_ALL='UNKNOWN_BASIS_TOKEN_ACCOUNTS',BACKFILL_OTHER='UNKNOWN_BASIS_TOKEN_ACCOUNTS_EXCLUDING_DOCUMENTED_MAYHEM_V1';
const BACKFILL_OPEN='EARLIER_OPENING_BASIS_SEGMENT_V1';
const isBackfill=selection=>[BACKFILL_ALL,BACKFILL_OTHER,BACKFILL_OPEN].includes(selection);
const COHORT_ALL='FIRST_N_FROZEN_ACTIVITY_COHORT_NOT_PROFIT_RANKING',COHORT_OTHER='FIRST_N_FROZEN_ACTIVITY_COHORT_EXCLUDING_DOCUMENTED_MAYHEM_V1';
function cohortMembers(cohort,selection,n){
 need([COHORT_ALL,COHORT_OTHER].includes(selection),'unknown cohort selection');
 return cohort.wallets.map(w=>w.wallet).filter(w=>selection!==COHORT_OTHER||w!==MAYHEM_VAULT).slice(0,n);
}
const participantRole=wallet=>wallet===MAYHEM_VAULT?'DOCUMENTED_PUMP_MAYHEM_SOL_VAULT':'UNRESOLVED_PARTICIPANT_ROLE';
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=x=>JSON.stringify(x),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const int=(x,min,max)=>{const n=Number(x);need(Number.isSafeInteger(n)&&n>=min&&n<=max,'numeric option outside bound');return n};
const write=(p,v)=>fs.writeFileSync(p,json(v)+'\n',{flag:'wx',mode:0o600});
const add=(o,k,n=1)=>{o[k]=(o[k]??0)+n};
const txKey=(s,slot)=>json([s,slot]);
const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
function atomic(p,bytes){
 const tmp=p+'.tmp';need(!fs.existsSync(p),'immutable artifact already exists');
 const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 fs.renameSync(tmp,p);
 const dir=fs.openSync(path.dirname(p),'r');try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}
}
function immutable(p,v){atomic(p,Buffer.from(json(v)+'\n'))}
function verifyBaseline(base){
 const report=read(path.join(base,'report.json')),b=fs.readFileSync(path.join(base,'cohort.json')),cohort=JSON.parse(b);
 need(report.version==='RUST-CATEGORY5-STREAM-2'&&report.integrity?.profileRawFlowsExact===true&&sha(b)===report.artifactSha256?.['cohort.json']&&cohort.cursor===report.snapshot.cursor&&cohort.checkpointHash===report.snapshot.checkpointHash&&cohort.wallets.length===64,'invalid frozen baseline');
 need(cohort.wallets.every(w=>key(w.wallet))&&new Set(cohort.wallets.map(w=>w.wallet)).size===64,'invalid cohort');
 return {report,cohort,hash:sha(b)};
}
// A forward anchor is a previously captured, hash-bound checkpoint of
// the original cohort, not a new cohort or a selection on observed returns.
function forwardBounds(cohort,snapshot,width,lag,offset=0){
 need(safe(cohort.cutoffSlot)&&safe(snapshot.maxSlot)&&safe(snapshot.asOfMs)&&safe(cohort.selectedAt)&&safe(cohort.deadlineAt)&&snapshot.asOfMs>=cohort.selectedAt&&snapshot.asOfMs<=cohort.deadlineAt,'checkpoint outside frozen observation period');
 int(width,1,10000);int(lag,256,100000);int(offset,0,900000);
 const upper=snapshot.maxSlot-lag-offset,lower=upper-width+1;
 need(safe(upper)&&safe(lower)&&lower>cohort.cutoffSlot,'forward window overlaps original baseline');
 return {lower,upper};
}
function forwardAnchor(base,checkpoint,v=verifyBaseline(base)){
 const dir=fs.realpathSync(checkpoint),bytes=fs.readFileSync(path.join(dir,'report.json')),r=JSON.parse(bytes);
 need(dir!==base&&r.version==='RUST-CATEGORY5-STREAM-2'&&r.baseline===base&&r.snapshot?.selection==='FROZEN_COHORT'&&r.snapshot.source===v.report.snapshot.source&&safe(r.snapshot.cursor)&&r.snapshot.cursor>v.cohort.cursor&&/^[a-f0-9]{64}$/.test(r.snapshot.checkpointHash),'invalid forward checkpoint source');
 need(['canonicalPopulationExact','walletPartitionExact','independentRawFlowsExact','profileRawFlowsExact','nativeDerivationErrors','nativeReceiptConflicts','cohortPrefixExact'].every(k=>r.integrity?.[k]===true)&&r.forward?.wallets===64&&r.forward.rows?.length===64&&r.forward.rows.every(w=>w.prefixParity===true)&&json(r.forward.rows.map(w=>w.wallet).sort())===json(v.cohort.wallets.map(w=>w.wallet).sort()),'forward integrity incomplete');
 need(r.artifactSha256?.['cohort.json']===v.hash&&sha(fs.readFileSync(path.join(dir,'cohort.json')))===v.hash&&json(ordered(r.implementationSha256))===json(ordered(v.report.implementationSha256)),'frozen forward identity changed');
 return {dir,hash:sha(bytes),snapshot:r.snapshot};
}
function initForward(args){
 const [directory,baseline,checkpoint,root,widthText='1000',pages='16',requests='512',offsetText='0']=args;
 need(directory&&baseline&&checkpoint&&root,'usage: forward-init DIRECTORY BASELINE CHECKPOINT NEW_ROOT [SLOT_SPAN=1000] [PAGES=16] [REQUESTS=512] [OLDER_OFFSET=0]');
 const source=fs.realpathSync(directory),base=fs.realpathSync(baseline),v=verifyBaseline(base),a=forwardAnchor(base,checkpoint,v),dest=path.resolve(root),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[source,base,a.dir].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external forward run required');
 const width=int(widthText,1,10000),lag=256,offset=int(offsetText,0,900000),bounds=forwardBounds(v.cohort,a.snapshot,width,lag,offset),wallets=cohortMembers(v.cohort,COHORT_OTHER,63),p=int(pages,1,100),max=int(requests,63,512);
 need(wallets.length===63&&max<=wallets.length*p,'invalid forward request budget');
 const plan={version:VERSION,source,baseline:base,cohortSha256:v.hash,baselineCursor:v.cohort.cursor,baselineCheckpointHash:v.cohort.checkpointHash,baselineSource:v.report.snapshot.source,selection:COHORT_OTHER,wallets,lowerSlot:bounds.lower,upperSlot:bounds.upper,maxPagesPerWallet:p,maxRequests:max,estimatedMaxCU:max*CU,pageSize:100,createdAt:new Date().toISOString(),forward:{version:'CATEGORY5-FORWARD-ANCHOR-1',checkpoint:a.dir,reportSha256:a.hash,cursor:a.snapshot.cursor,checkpointHash:a.snapshot.checkpointHash,width,lag,offset}};
 // Validate the read-only canonical join before charging any requests.
 const c=canonical(plan);const participants=[...c.rows.values()].reduce((n,m)=>n+m.size,0);
 need(participants>0,'empty observed forward window; no acquisition authorized');
 fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'attempts'),{mode:0o700});immutable(path.join(dest,'plan.json'),plan);
 console.log(JSON.stringify({...plan,observedCanonicalParticipants:participants,coverageComplete:false},null,2));
}
function init(args){
 const [directory,baseline,root,walletCount='4',pages='2',requests='8',span='10000',mode='all']=args;
 need(['all','non-mayhem'].includes(mode),'mode must be all or non-mayhem');
 const selection=mode==='non-mayhem'?COHORT_OTHER:COHORT_ALL;
 need(directory&&baseline&&root,'usage: init DIRECTORY BASELINE NEW_ROOT [WALLETS=4] [PAGES_PER_WALLET=2] [MAX_REQUESTS=8] [SLOT_SPAN=10000] [all|non-mayhem]');
 const source=fs.realpathSync(directory),base=fs.realpathSync(baseline),dest=path.resolve(root),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&parent!==source&&!parent.startsWith(source+path.sep)&&parent!==base&&!parent.startsWith(base+path.sep),'new external evidence directory required');
 const {report,cohort,hash}=verifyBaseline(base),n=int(walletCount,1,64),p=int(pages,1,100),max=int(requests,1,512),width=int(span,1,1000000);
 const wallets=cohortMembers(cohort,selection,n);
 need(wallets.length===n&&max<=n*p&&max>=n,'wallet count or request budget exceeds selected cohort');
 const upper=cohort.cutoffSlot;need(safe(upper)&&upper>=width,'invalid historical slot bound');
 const plan={version:VERSION,source,baseline:base,cohortSha256:hash,baselineCursor:cohort.cursor,baselineCheckpointHash:cohort.checkpointHash,baselineSource:report.snapshot.source,selection,wallets,lowerSlot:upper-width+1,upperSlot:upper,maxPagesPerWallet:p,maxRequests:max,estimatedMaxCU:max*CU,pageSize:100,createdAt:new Date().toISOString()};
 fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'attempts'),{mode:0o700});
 immutable(path.join(dest,'plan.json'),plan);console.log(JSON.stringify(plan,null,2));
}
function load(root,allowBackfill=true,depth=0){
 need(depth<=2,'opening segment ancestry depth exceeded');
 const dir=fs.realpathSync(root),planBytes=fs.readFileSync(path.join(dir,'plan.json')),plan=JSON.parse(planBytes),v=verifyBaseline(plan.baseline);
 need(plan.version===VERSION&&plan.cohortSha256===v.hash&&plan.baselineCursor===v.cohort.cursor&&plan.baselineCheckpointHash===v.cohort.checkpointHash&&plan.baselineSource===v.report.snapshot.source&&(plan.forward?plan.lowerSlot>v.cohort.cutoffSlot:plan.selection===BACKFILL_OPEN?plan.upperSlot<v.cohort.cutoffSlot:plan.upperSlot===v.cohort.cutoffSlot)&&safe(plan.upperSlot)&&safe(plan.lowerSlot)&&plan.lowerSlot<=plan.upperSlot&&plan.upperSlot-plan.lowerSlot<1000000,'plan baseline changed');
 if(plan.forward){
  const f=plan.forward,a=forwardAnchor(plan.baseline,f.checkpoint,v),b=forwardBounds(v.cohort,a.snapshot,f.width,f.lag,f.offset);
  need(f.version==='CATEGORY5-FORWARD-ANCHOR-1'&&plan.selection===COHORT_OTHER&&f.lag===256&&f.reportSha256===a.hash&&f.cursor===a.snapshot.cursor&&f.checkpointHash===a.snapshot.checkpointHash&&b.lower===plan.lowerSlot&&b.upper===plan.upperSlot&&plan.wallets?.length===63,'forward plan binding changed');
 }
 if(isBackfill(plan.selection)){
  need(!plan.forward,'forward backfill not supported');
  need(allowBackfill,'nested backfill is forbidden');
  const p=load(plan.parentRoot,false),a=parentAudit(p,plan.parentAuditFile);
  need(plan.parentPlanSha256===p.planSha256&&plan.parentAuditSha256===a.hash&&plan.source===p.plan.source&&plan.baseline===p.plan.baseline&&(plan.selection===BACKFILL_OPEN?plan.upperSlot<p.plan.lowerSlot:plan.upperSlot===p.plan.upperSlot)&&plan.lowerSlot<p.plan.lowerSlot,'backfill parent binding changed');
  int(plan.targets?.length,1,8);
  if(plan.selection===BACKFILL_OPEN){
   const prior=openingParent(plan.previousBackfillRoot,depth+1);
   need(prior.ctx.planSha256===plan.previousBackfillPlanSha256&&prior.hash===plan.previousBackfillAuditSha256&&prior.ctx.plan.parentPlanSha256===p.planSha256&&prior.ctx.plan.parentAuditSha256===a.hash&&plan.upperSlot===prior.ctx.plan.lowerSlot-1&&p.plan.upperSlot-plan.lowerSlot<1000000&&json(plan.targets)===json(prior.targets),'opening segment parent or targets changed');
  }else need(json(plan.targets)===json(selectTargets(a.report,plan.targets.length,plan.selection)),'backfill target membership changed');
  need(json(plan.wallets)===json(plan.targets.map(t=>t.account)),'backfill addresses changed');
 }else{
  need([COHORT_ALL,COHORT_OTHER].includes(plan.selection)&&Array.isArray(plan.wallets)&&plan.wallets.length>=1&&plan.wallets.length<=64&&json(plan.wallets)===json(cohortMembers(v.cohort,plan.selection,plan.wallets.length)),'plan wallet membership changed');
 }
 int(plan.maxPagesPerWallet,1,100);int(plan.maxRequests,1,512);need(plan.estimatedMaxCU===plan.maxRequests*CU&&plan.pageSize===100,'plan budget changed');
 const ctx={dir,plan,planSha256:sha(planBytes),attempts:path.join(dir,'attempts')};
 ctx.continuations=[];
 for(let i=1;i<=2;i++){
  const extension=path.join(dir,'continuation-v'+i+'.json');
  if(!fs.existsSync(extension)){need(i!==1||!fs.existsSync(path.join(dir,'continuation-v2.json')),'missing first continuation');break}
  const b=fs.readFileSync(extension),e=JSON.parse(b);
  validateContinuation(ctx,e);ctx.continuation=e;ctx.continuationSha256=sha(b);ctx.continuations.push({...e,sha256:ctx.continuationSha256});
 }
 return ctx;
}
// Extend only a completed, error-free prefix; preserve plan bytes and all RPC tickets.
function extensionAt(ctx,id){
 return (ctx.continuations??(ctx.continuation?[{...ctx.continuation,sha256:ctx.continuationSha256}]:[])).filter(e=>id>e.afterAttempt).at(-1);
}
function pageCap(ctx,wallet,id){
 const chain=ctx.continuations??(ctx.continuation?[ctx.continuation]:[]);
 return chain.filter(e=>id>e.afterAttempt&&e.wallets.includes(wallet)).at(-1)?.maxPagesPerWallet??ctx.plan.maxPagesPerWallet;
}
function cappedWallets(ctx,st){
 return [...st.states].filter(([w,v])=>!v.terminal&&!v.ambiguousEnd&&v.token!==null&&v.pages===pageCap(ctx,w,st.attempted+1)).map(([w])=>w);
}
function validateContinuation(ctx,e){
 const {plan}=ctx;
 need(!isBackfill(plan.selection)&&plan.selection===COHORT_OTHER&&e.version===(ctx.continuation?'CATEGORY5-CONTINUATION-2':'CATEGORY5-CONTINUATION-1')&&e.planSha256===ctx.planSha256&&e.previousContinuationSha256===ctx.continuationSha256,'continuation plan mismatch');
 int(e.afterAttempt,1,plan.maxRequests);int(e.maxPagesPerWallet,(ctx.continuation?.maxPagesPerWallet??plan.maxPagesPerWallet)+1,100);
 need(!ctx.continuation||e.afterAttempt>ctx.continuation.afterAttempt,'continuation must advance journal');
 const st=inspect(ctx,()=>{},e.afterAttempt);
 need(st.attempted===e.afterAttempt&&st.validPages===e.afterAttempt&&st.unresolved===0&&Object.keys(st.failures).length===0&&st.journalSha256===e.prefixJournalSha256,'continuation prefix mismatch');
 const targets=cappedWallets(ctx,st);
 need(targets.length>0&&json(e.wallets)===json(targets)&&[...st.states].every(([w,v])=>v.terminal||targets.includes(w)),'continuation target mismatch');
 need(e.maxAdditionalRequests===targets.reduce((n,w)=>n+e.maxPagesPerWallet-pageCap(ctx,w,e.afterAttempt+1),0)&&e.afterAttempt+e.maxAdditionalRequests<=plan.maxRequests,'continuation exceeds original RPC budget');
}
function initContinuation(root,pages='24'){
 const ctx=load(root),{dir,plan}=ctx,lock=path.join(dir,'.collector-lock');
 need((ctx.continuations?.length??0)<2,'second continuation already exists; resume collect');
 fs.mkdirSync(lock,{mode:0o700});
 try{
  const st=inspect(ctx),wallets=cappedWallets(ctx,st),maxPagesPerWallet=int(pages,(ctx.continuation?.maxPagesPerWallet??plan.maxPagesPerWallet)+1,100);
  const e={version:ctx.continuation?'CATEGORY5-CONTINUATION-2':'CATEGORY5-CONTINUATION-1',planSha256:ctx.planSha256,...(ctx.continuation?{previousContinuationSha256:ctx.continuationSha256}:{}),afterAttempt:st.attempted,prefixJournalSha256:st.journalSha256,wallets,maxPagesPerWallet,maxAdditionalRequests:wallets.reduce((n,w)=>n+maxPagesPerWallet-pageCap(ctx,w,st.attempted+1),0)};
  validateContinuation(ctx,e);immutable(path.join(dir,'continuation-v'+(ctx.continuation?2:1)+'.json'),e);console.log(JSON.stringify({...e,estimatedAdditionalCU:e.maxAdditionalRequests*CU},null,2));
 }finally{fs.rmSync(lock,{recursive:true,force:true})}
}

function config(plan,token){
 return {transactionDetails:'full',sortOrder:'desc',limit:plan.pageSize,commitment:'finalized',encoding:'jsonParsed',maxSupportedTransactionVersion:1,filters:{slot:{gte:plan.lowerSlot,lte:plan.upperSlot},status:'any'},...(token===null?{}:{paginationToken:token})};
}
function validatePage(body,ticket,plan,prior){
 const j=JSON.parse(body);
 need(j.jsonrpc==='2.0'&&j.id===ticket.id&&!j.error&&Array.isArray(j.result?.data),'RPC response not a full history page');
 const list=j.result.data,token=j.result.paginationToken??null;
 need(list.length<=plan.pageSize&&(token===null||typeof token==='string'&&token.length>0&&token.length<=1024),'page limit or token invalid');
 need(token===null||list.length>0&&token!==ticket.token&&!prior.tokens.has(token),'nonprogressing pagination token');
 let prev=prior.last;
 const validated=[];
 for(const tx of list){
  const sig=tx?.transaction?.signatures?.[0],slot=tx?.slot,index=tx?.transactionIndex,meta=tx?.meta,msg=tx?.transaction?.message;
  need(key(sig,64)&&safe(slot)&&slot>=plan.lowerSlot&&slot<=plan.upperSlot&&safe(index)&&meta&&Object.hasOwn(meta,'err')&&msg&&Array.isArray(msg.accountKeys)&&msg.accountKeys.every(k=>typeof k==='object'&&key(k?.pubkey))&&Array.isArray(msg.instructions),'invalid full parsed transaction identity or schema');
  need(prev===null||slot<prev.slot||slot===prev.slot&&index<prev.index,'non-descending or duplicate transaction position');
  need(!prior.signatures.has(sig)&&!validated.some(x=>x.sig===sig),'repeated signature in wallet pagination');
  const present=msg.accountKeys.some(k=>k.pubkey===ticket.wallet);
  const owned=[...(Array.isArray(meta.preTokenBalances)?meta.preTokenBalances:[]),...(Array.isArray(meta.postTokenBalances)?meta.postTokenBalances:[])].some(b=>b?.owner===ticket.wallet);
  need(isBackfill(plan.selection)?present:present||owned,'unbound address-history result');
  prev={slot,index};validated.push({sig,tx,present,owned});
 }
 // A full page without a token is ambiguous even if the provider omitted its cursor.
 return {validated,token,last:prev,terminal:token===null&&list.length<plan.pageSize,ambiguousEnd:token===null&&list.length===plan.pageSize};
}
function emptyWallet(){return {pages:0,token:null,terminal:false,ambiguousEnd:false,last:null,tokens:new Set(),signatures:new Set(),transactions:0}}
function inspect(ctx,onTx=()=>{},prefixLimit=null){
 const {plan,attempts,planSha256}=ctx,states=new Map(plan.wallets.map(w=>[w,emptyWallet()]));
 const allFiles=fs.readdirSync(attempts).filter(n=>/^\d{6}\.request\.json$/.test(n)).sort();
 const files=prefixLimit===null?allFiles:allFiles.slice(0,prefixLimit);
 need(files.length<=(ctx.continuation?ctx.continuation.afterAttempt+ctx.continuation.maxAdditionalRequests:plan.maxRequests),'persisted request budget exceeded');
 let validPages=0,unresolved=0,compressedBytes=0;const failures={};
 const journalHash=createHash('sha256');
 for(let i=0;i<files.length;i++){
  const id=i+1,prefix=String(id).padStart(6,'0');
  need(files[i]===prefix+'.request.json','attempt journal discontinuity');
  const ticketBytes=fs.readFileSync(path.join(attempts,files[i])),ticket=JSON.parse(ticketBytes),s=states.get(ticket.wallet);
  journalHash.update(sha(ticketBytes));
  need(s&&ticket.id===id&&ticket.planSha256===planSha256&&ticket.page===s.pages+1&&ticket.token===s.token&&json(ticket.request)===json({jsonrpc:'2.0',id,method:'getTransactionsForAddress',params:[ticket.wallet,config(plan,ticket.token)]})&&!s.terminal&&!s.ambiguousEnd&&s.pages<pageCap(ctx,ticket.wallet,id),'request journal provenance mismatch');
  need(ticket.continuationSha256===extensionAt(ctx,id)?.sha256,'continuation ticket provenance mismatch');
  const p=path.join(attempts,prefix+'.result.json');
  if(!fs.existsSync(p)){unresolved++;continue}
  const resultBytes=fs.readFileSync(p),result=JSON.parse(resultBytes);journalHash.update(sha(resultBytes));need(result.id===id&&result.planSha256===planSha256,'result provenance mismatch');
  if(result.status!=='OK'){add(failures,result.status);continue}
  const compressed=fs.readFileSync(path.join(attempts,prefix+'.json.gz'));
  need(sha(compressed)===result.compressedSha256&&compressed.length===result.compressedBytes,'compressed receipt mismatch');
  const body=gunzipSync(compressed,{maxOutputLength:MAX_BODY});
  need(sha(body)===result.rawSha256&&body.length===result.rawBytes,'raw page receipt mismatch');
  const page=validatePage(body,ticket,plan,s);
  for(const item of page.validated){s.signatures.add(item.sig);onTx(ticket.wallet,item,{attempt:id,rawSha256:result.rawSha256});}
  s.pages++;s.transactions+=page.validated.length;s.token=page.token;s.last=page.last;s.terminal=page.terminal;s.ambiguousEnd=page.ambiguousEnd;
  if(s.token!==null)s.tokens.add(s.token);
  compressedBytes+=compressed.length;validPages++;
 }
 return {states,attempted:files.length,validPages,unresolved,failures,compressedBytes,journalSha256:journalHash.digest('hex')};
}
async function boundedBody(response){
 const reader=response.body?.getReader();need(reader,'missing HTTP response body');let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;need(size<=MAX_BODY,'response byte cap exceeded');chunks.push(Buffer.from(value))}}finally{await reader.cancel().catch(()=>{})}
 return Buffer.concat(chunks,size);
}
async function collect(root){
 const ctx=load(root),{dir,plan,planSha256,attempts}=ctx;
 const api=process.env.ALCHEMY_API_KEY;
 need(typeof api==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(api),'set ALCHEMY_API_KEY locally');
 const lock=path.join(dir,'.collector-lock');fs.mkdirSync(lock,{mode:0o700});
 try{
  immutable(path.join(lock,'owner.json'),{pid:process.pid,at:new Date().toISOString()});
  const st=inspect(ctx);let id=st.attempted;
  // Round-robin across the frozen selected wallets, avoiding concentration on one busy address.
  while(id<(ctx.continuation?ctx.continuation.afterAttempt+ctx.continuation.maxAdditionalRequests:plan.maxRequests)){
   const available=[...st.states].filter(([w,s])=>!s.terminal&&!s.ambiguousEnd&&s.pages<pageCap(ctx,w,id+1)).sort((a,b)=>a[1].pages-b[1].pages);
   if(!available.length)break;
   const [wallet,s]=available[0],ticket={id:++id,planSha256,wallet,page:s.pages+1,token:s.token,at:new Date().toISOString()};
   if(extensionAt(ctx,id))ticket.continuationSha256=extensionAt(ctx,id).sha256;
   ticket.request={jsonrpc:'2.0',id,method:'getTransactionsForAddress',params:[wallet,config(plan,s.token)]};
   const prefix=path.join(attempts,String(id).padStart(6,'0'));
   // Charge the persistent attempt budget BEFORE any external call; crashes never reset it.
   immutable(prefix+'.request.json',ticket);
   let response,body,page;
   try{
    response=await fetch('https://solana-mainnet.g.alchemy.com/v2/'+api,{method:'POST',headers:{'Content-Type':'application/json'},body:json(ticket.request),redirect:'error',signal:AbortSignal.timeout(45000)});
    body=await boundedBody(response);
    if(!response.ok){immutable(prefix+'.result.json',{id,planSha256,status:'HTTP_'+response.status});console.log(json({id,status:'HTTP_'+response.status,action:'STOP_NO_AUTOMATIC_RETRY'}));break}
    if(body.includes(Buffer.from(api))){immutable(prefix+'.result.json',{id,planSha256,status:'SECRET_ECHO_REFUSED'});break}
    const envelope=JSON.parse(body);
    if(envelope.error){immutable(prefix+'.result.json',{id,planSha256,status:'RPC_ERROR',code:Number.isSafeInteger(envelope.error.code)?envelope.error.code:null});console.log(json({id,status:'RPC_ERROR',code:envelope.error.code,action:'STOP_NO_AUTOMATIC_RETRY'}));break}
    page=validatePage(body,ticket,plan,s);
   }catch{
    immutable(prefix+'.result.json',{id,planSha256,status:'NETWORK_OR_SCHEMA_REFUSED'});
    console.log(json({id,status:'NETWORK_OR_SCHEMA_REFUSED',action:'STOP_NO_AUTOMATIC_RETRY'}));break;
   }
   const compressed=gzipSync(body,{level:3});
   atomic(prefix+'.json.gz',compressed);
   immutable(prefix+'.result.json',{id,planSha256,status:'OK',rawSha256:sha(body),rawBytes:body.length,compressedSha256:sha(compressed),compressedBytes:compressed.length});
   s.pages++;s.transactions+=page.validated.length;s.last=page.last;s.token=page.token;s.terminal=page.terminal;s.ambiguousEnd=page.ambiguousEnd;
   if(s.token!==null)s.tokens.add(s.token);
   for(const x of page.validated)s.signatures.add(x.sig);
   console.log(json({id,wallet,page:s.pages,transactions:page.validated.length,totalWalletTransactions:s.transactions,terminal:s.terminal,ambiguousEnd:s.ambiguousEnd,estimatedAttemptCU:id*CU}));
   // One request at a time, at most one new request per second.
   await sleep(1000);
  }
  const end=inspect(ctx);
  console.log(JSON.stringify({attempted:end.attempted,validPages:end.validPages,estimatedAttemptCU:end.attempted*CU,unresolved:end.unresolved,failures:end.failures,compressedBytes:end.compressedBytes},null,2));
 }finally{fs.rmSync(lock,{recursive:true,force:true})}
}
function canonical(plan){
 const db=new DatabaseSync(path.join(plan.source,'meme-token-v1.sqlite'),{readOnly:true}),rows=new Map(plan.wallets.map(w=>[w,new Map()]));
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
  const checkpoint=db.prepare('SELECT cursor,hash,source FROM checkpoint WHERE id=1').get();
  need(checkpoint.source===plan.baselineSource&&checkpoint.cursor>=(plan.forward?.cursor??plan.baselineCursor),'canonical projection changed source');
  const q=db.prepare(`SELECT t.wallet,t.mint,t.side,t.slot,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,e.signature,e.program,json_extract(e.body,'$.payload') AS payload,e.state,e.receipt_id AS eventReceipt,t.receipt_id AS tradeReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.slot>=? AND t.slot<=? AND t.receipt_id<=? AND t.wallet IN (${plan.wallets.map(()=>'?').join(',')})`);
  let n=0;
  for(const row of q.iterate(plan.lowerSlot,plan.upperSlot,plan.forward?.cursor??plan.baselineCursor,...plan.wallets)){
   need(++n<=500000&&row.state==='TRADE'&&row.eventReceipt===row.tradeReceipt&&row.eventSlot===row.slot&&key(row.signature,64)&&typeof row.payload==='string','invalid or oversized canonical join');
   const m=rows.get(row.wallet),k=txKey(row.signature,row.slot);if(!m.has(k))m.set(k,[]);m.get(k).push(row);
  }
  db.exec('COMMIT');return {rows,checkpoint};
 }finally{db.close()}
}
function audit(root,out,nonceResearch=false){
 const ctx=load(root,false),{dir,plan}=ctx,forward=!!plan.forward;
 need(forward?nonceResearch==='amount-guards':true,'use forward-audit for a forward run');
 need(!fs.existsSync(path.join(dir,'.collector-lock')),'stop Alchemy acquisition before audit (Helius can remain running)');
 const dest=path.resolve(out??path.join(dir,'audit.json')),parent=fs.realpathSync(path.dirname(dest));
 need(parent!==plan.source&&!parent.startsWith(plan.source+path.sep)&&parent!==plan.baseline&&!parent.startsWith(plan.baseline+path.sep)&&!fs.existsSync(dest),'new external audit path required');
 const c=canonical(plan),records=new Map(plan.wallets.map(w=>[w,[]])),identity=new Map(),conflicts=new Set(),statuses={},reasons={};
 const forwardActivity=new Map(plan.wallets.map(w=>[w,[]])),forwardComplex=[];
 let matched=0,extra=0,direct=0,mediated=0,usdc=0,errors=0,failed=0;
 const st=inspect(ctx,(wallet,item,proof)=>{
  const {sig,tx}=item,k=txKey(sig,tx.slot),hash=sha(json(ordered(tx)));
  if(identity.has(k)&&identity.get(k)!==hash)conflicts.add(k);else identity.set(k,hash);
  const observed=c.rows.get(wallet).get(k)??[];
  matched+=Number(observed.length>0);extra+=Number(!observed.length);
  let e;
  try{const decoded=decodeTransactionEvents(tx);e=nativeRecord(tx,wallet,sig,tx.slot,observed,decoded,{nonceResearch});if(forward&&observed.length&&e.status==='ACCOUNT_CHANGES_ONLY')forwardComplex.push({wallet,signature:sig,slot:tx.slot,providerReceipt:proof,...replayAccountState(tx,wallet,decoded,observed,{lifecycleV2:true})})}
  catch{e={status:'DERIVATION_ERROR'};}
  if(forward){const keys=tx.transaction.message.accountKeys;forwardActivity.get(wallet).push({signature:sig,slot:tx.slot,failed:tx.meta.err!==null,signed:keys.some(x=>x.pubkey===wallet&&x.signer===true),payer:keys[0]?.pubkey===wallet,fee:safe(tx.meta.fee)?String(tx.meta.fee):null});}
  records.get(wallet).push({...e,wallet,signature:sig,slot:tx.slot,transactionIndex:tx.transactionIndex,providerReceipt:proof,canonicalRows:observed.length});
 });
 const wallets=[],canonicalQualification={statuses:{},reasons:{},qualifiedParticipants:0,qualifiedTradeRows:0},rejectionShapes=new Map(),paymentRecipients=new Map();
 for(const [wallet,rows] of records){
  const state=st.states.get(wallet),observed=c.rows.get(wallet),present=new Set(rows.map(r=>txKey(r.signature,r.slot)));
  let matchedCanonical=0,missingCanonical=0,matchedRows=0,missingRows=0;
  for(const [k,rs] of observed){
   if(present.has(k)){matchedCanonical++;matchedRows+=rs.length;}
   else{missingCanonical++;missingRows+=rs.length;rows.push({wallet,signature:rs[0].signature,slot:rs[0].slot,status:'MISSING_TRANSACTION'});}
  }
  for(let i=0;i<rows.length;i++){
   let r=rows[i];
   if(conflicts.has(txKey(r.signature,r.slot)))r=rows[i]={wallet,signature:r.signature,slot:r.slot,status:'CONFLICTING_PROVIDER_TRANSACTION'};
   add(statuses,r.status);if(r.qualificationReason)add(reasons,r.qualificationReason);
   if(r.canonicalRows>0&&r.rejectedDirectInstruction){const k=json(r.rejectedDirectInstruction),g=rejectionShapes.get(k)??{...r.rejectedDirectInstruction,count:0,examples:[]};g.count++;if(g.examples.length<3)g.examples.push({wallet,signature:r.signature,slot:r.slot,providerReceipt:r.providerReceipt});rejectionShapes.set(k,g);}
   if(r.canonicalRows>0){add(canonicalQualification.statuses,r.status);add(canonicalQualification.reasons,r.qualificationReason??'NO_REASON');if(['SINGLE_SWAP_CASH_FLOW_CANDIDATE','MEDIATED_SWAP_CASH_FLOW_CANDIDATE'].includes(r.status)){canonicalQualification.qualifiedParticipants++;canonicalQualification.qualifiedTradeRows+=r.canonicalRows;}}
   const payment=externalPaymentEvidence(r);
   if(payment)for(const x of payment.transfers){
    const g=paymentRecipients.get(x.destination)??{destination:x.destination,transfers:0,lamports:0n,wallets:new Set(),examples:[]};
    g.transfers++;g.lamports+=BigInt(x.lamports);g.wallets.add(wallet);
    if(g.examples.length<2)g.examples.push({wallet,signature:r.signature,slot:r.slot,lamports:x.lamports,providerReceipt:r.providerReceipt});
    paymentRecipients.set(x.destination,g);
   }
   direct+=Number(r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE');mediated+=Number(r.status==='MEDIATED_SWAP_CASH_FLOW_CANDIDATE');usdc+=Number(!!r.usdcAccountFlow);
   failed+=Number(r.status==='FAILED_TRANSACTION');errors+=Number(r.status==='DERIVATION_ERROR');
  }
  const profile=nativeProfile(rows);
  const inventoryReplay=st.unresolved===0&&Object.keys(st.failures).length===0&&state.terminal&&missingCanonical===0&&rows.every(r=>!['DERIVATION_ERROR','CONFLICTING_PROVIDER_TRANSACTION'].includes(r.status))?replayAccountInventory(rows):null;
  wallets.push({wallet,participantRole:participantRole(wallet),pages:state.pages,providerTransactions:state.transactions,providerAddressWindowExhausted:state.terminal,ambiguousEnd:state.ambiguousEnd,remainingCursor:state.token!==null,matchedCanonical,missingCanonical,matchedRows,missingRows,conditionalProfile:profile,inventoryReplay,externalPaymentSensitivity:inventoryReplay?replayExternalPaymentSensitivity(rows):null,historyComplete:false,inventoryVerified:false,netProfitVerified:false});
 }
 const result={version:VERSION,selection:plan.selection,planSha256:ctx.planSha256,baseline:plan.baseline,cohortSha256:plan.cohortSha256,slotWindow:{lower:plan.lowerSlot,upper:plan.upperSlot},projectionReadCheckpoint:c.checkpoint,acquisition:{attempted:st.attempted,validPages:st.validPages,unresolvedAttempts:st.unresolved,failures:st.failures,estimatedAttemptCU:st.attempted*CU,compressedBytes:st.compressedBytes,providerParticipantTransactions:matched+extra,uniqueSignatureSlotPairs:identity.size,duplicateParticipantOccurrences:matched+extra-identity.size},canonical:{matchedParticipants:matched,missingParticipants:wallets.reduce((n,w)=>n+w.missingCanonical,0),additionalAddressTransactions:extra,matchedTradeRows:wallets.reduce((n,w)=>n+w.matchedRows,0),missingTradeRows:wallets.reduce((n,w)=>n+w.missingRows,0)},statuses,reasons,qualification:{direct,mediated,usdc,failed,derivationErrors:errors,conflictingTransactions:conflicts.size},wallets,checks:{validProviderPages:st.validPages>0,allSelectedWalletsObserved:wallets.every(w=>w.pages>0),allAddressWindowsExhausted:wallets.every(w=>w.providerAddressWindowExhausted),allKnownCanonicalParticipantsRecovered:wallets.every(w=>w.missingCanonical===0),zeroConflicts:conflicts.size===0,zeroDerivationErrors:errors===0},coverageComplete:false,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Separate compressed immutable provider page receipts; logical dedup by signature and slot, not physical dedup across provider pages. No copy of the canonical database or live archive.','Address-index results may omit token-account-only and off-index activity; terminal pagination is not independent proof of complete owned-account history.','Canonical join is current read-only projection bounded to baseline receipt and slot limits, not a historical database snapshot.','Conditional SOL accounting only; missing canonical observations invalidate inventory basis. No lifetime net profit, strategy or execution qualification.','CU estimate uses published per-method cost, not actual dashboard billing; provider account quota is independent of this local run cap.']};
 result.inventoryReplay={version:INVENTORY_VERSION,scope:'CONDITIONAL_ACCOUNT_LOCAL_NOT_COMPLETE_WALLET',walletsReplayed:wallets.filter(w=>w.inventoryReplay!==null).length};
 for(const k of ['qualifiedBuys','fullyMatchedSales','mixedBasisSales','unknownBasisSales','unsupportedSwapCandidates','nonzeroOpeningAccounts','continuityResets','inventoryResets','partialEvidenceBarriers','ambiguousOrderBarriers'])result.inventoryReplay[k]=wallets.reduce((n,w)=>n+(w.inventoryReplay?.[k]??0),0);
 result.inventoryReplay.walletsWithMatchedSales=wallets.filter(w=>(w.inventoryReplay?.fullyMatchedSales??0)>0).length;
 result.canonicalQualification=canonicalQualification;
 if(nonceResearch&&!forward){const base=parentAudit(ctx,'audit-inventory-v6.json');need(Object.values(result.checks).every(Boolean)&&st.attempted===base.report.acquisition.attempted&&json(ordered(result.canonical))===json(ordered(base.report.canonical)),'research replay differs from frozen acquisition');result.accountingExperiment={version:nonceResearch==='amount-guards'?'CATEGORY5-LIGHTHOUSE-AMOUNT-1':nonceResearch==='amm-split'?'CATEGORY5-AMM-SPLIT-1':nonceResearch==='amm-lifecycle'?'CATEGORY5-AMM-LIFECYCLE-1':nonceResearch==='amm-wsol'?'CATEGORY5-AMM-WSOL-1':nonceResearch==='nested'?'CATEGORY5-NESTED-LIFECYCLE-1':nonceResearch==='lifecycle'?'CATEGORY5-MEDIATED-LIFECYCLE-1':nonceResearch==='clock'?'CATEGORY5-LIGHTHOUSE-DIRECT-1':nonceResearch==='buy-sell'?'CATEGORY5-NONCE-MEDIATED-BUY-SELL-1':'CATEGORY5-NONCE-MEDIATED-SELL-1',parentAuditSha256:base.hash,journalSha256:st.journalSha256,scope:'OPT_IN_NOT_BACKFILL_PARENT',qualifiedRecords:[...records.values()].flat().filter(r=>r.mediated?.nonceResearch&&!r.mediated?.nestedLifecycleResearch&&r.trade).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt})),netProfitVerified:false};
 if(nonceResearch==='buy-sell'){
  const previous=parentAudit(ctx,'audit-inventory-v7.json'),old=previous.report.accountingExperiment;
  need(old?.journalSha256===st.journalSha256&&old.parentAuditSha256===base.hash&&old.version==='CATEGORY5-NONCE-MEDIATED-SELL-1','V7 experiment ancestry mismatch');
  const now=new Map(result.accountingExperiment.qualifiedRecords.map(r=>[json([r.wallet,r.signature,r.slot]),r]));
  for(const r of old.qualifiedRecords){const k=json([r.wallet,r.signature,r.slot]);need(now.has(k)&&json(ordered(now.get(k)))===json(ordered(r)),'prior mediated outcome changed');now.delete(k)}
  const additions=[...now.values()];need(additions.every(r=>r.proof?.venueSpendLamports&&BigInt(r.proof.expectedCashLamports)<0n),'unexpected new mediated outcome');
  result.accountingExperiment.previousExperimentSha256=previous.hash;
  result.accountingExperiment.retainedSellRecords=old.qualifiedRecords.length;
  result.accountingExperiment.newBuyRecords=additions.length;
  result.accountingExperiment.newCanonicalBuyRecords=additions.filter(r=>r.canonicalRows>0).length;
 }
 }
 if(!forward&&['nested','amm-wsol','amm-lifecycle','amm-split','amount-guards'].includes(nonceResearch)){
  const amount=nonceResearch==='amount-guards',split=amount||nonceResearch==='amm-split',extended=split||nonceResearch==='amm-lifecycle',amm=extended||nonceResearch==='amm-wsol',previous=parentAudit(ctx,amount?'audit-inventory-v14.json':split?'audit-inventory-v13.json':extended?'audit-inventory-v12.json':amm?'audit-inventory-v11.json':'audit-inventory-v10.json'),old=previous.report.accountingExperiment;
  need(old?.version===(amount?'CATEGORY5-AMM-SPLIT-1':split?'CATEGORY5-AMM-LIFECYCLE-1':extended?'CATEGORY5-AMM-WSOL-1':amm?'CATEGORY5-NESTED-LIFECYCLE-1':'CATEGORY5-MEDIATED-LIFECYCLE-1')&&old.journalSha256===st.journalSha256&&old.parentAuditSha256===result.accountingExperiment.parentAuditSha256&&json(ordered(old.qualifiedRecords))===json(ordered(result.accountingExperiment.qualifiedRecords)),'V10 mediated evidence changed');
  const all=[...records.values()].flat();
  const guards=all.filter(r=>r.trade?.executionMode==='DIRECT'&&!r.qualifiedAdministrativeInstructions?.some(i=>i.type==='LIGHTHOUSE_OWNED_TOKEN_AMOUNT_BOUND')&&r.qualifiedAdministrativeInstructions?.some(i=>i.type==='LIGHTHOUSE_ACCOUNTLESS_SLOT_UPPER_BOUND')).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,guards:r.qualifiedAdministrativeInstructions.filter(i=>i.type==='LIGHTHOUSE_ACCOUNTLESS_SLOT_UPPER_BOUND'),providerReceipt:r.providerReceipt}));
  need(json(ordered(guards))===json(ordered(old.lighthouseDirect.records)),'V10 guard evidence changed');
  const rows=all.filter(r=>r.trade&&r.mediated?.nestedLifecycleResearch).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,lifecycle:r.mediated.nestedLifecycleResearch,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt}));
  result.accountingExperiment.previousExperimentSha256=previous.hash;result.accountingExperiment.lighthouseDirect=old.lighthouseDirect;result.accountingExperiment.lifecycle=old.lifecycle;
  result.accountingExperiment.nestedLifecycle={count:rows.length,canonicalRecords:rows.filter(r=>r.canonicalRows>0).length,buys:rows.filter(r=>r.side==='buy').length,sells:rows.filter(r=>r.side==='sell').length,records:rows};
  if(amm){
   need(json(ordered(old.nestedLifecycle))===json(ordered(result.accountingExperiment.nestedLifecycle)),'V11 nested lifecycle evidence changed');
   const added=all.filter(r=>r.trade&&r.mediated?.ammResearch&&!r.mediated?.ammLifecycleResearch).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt}));
   result.accountingExperiment.ammWsol={count:added.length,canonicalRecords:added.filter(r=>r.canonicalRows>0).length,buys:added.filter(r=>r.side==='buy').length,sells:added.filter(r=>r.side==='sell').length,records:added};
   if(extended){
    need(json(ordered(old.ammWsol))===json(ordered(result.accountingExperiment.ammWsol)),'V12 AMM evidence changed');
    const more=all.filter(r=>r.trade&&r.mediated?.ammLifecycleResearch&&!r.mediated?.ammSplitResearch).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,executionMode:r.trade.executionMode,cashLamports:r.trade.cashLamports,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt}));
    result.accountingExperiment.ammLifecycle={count:more.length,canonicalRecords:more.filter(r=>r.canonicalRows>0).length,buys:more.filter(r=>r.side==='buy').length,sells:more.filter(r=>r.side==='sell').length,records:more};
    if(split){need(json(ordered(old.ammLifecycle))===json(ordered(result.accountingExperiment.ammLifecycle)),'V13 lifecycle evidence changed');const rows=all.filter(r=>r.trade&&r.mediated?.ammSplitResearch).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt}));result.accountingExperiment.ammSplit={count:rows.length,canonicalRecords:rows.filter(r=>r.canonicalRows>0).length,records:rows};
    if(amount){need(json(ordered(old.ammSplit))===json(ordered(result.accountingExperiment.ammSplit)),'V14 split fee evidence changed');const newRows=all.filter(r=>r.trade&&r.qualifiedAdministrativeInstructions?.some(i=>i.type==='LIGHTHOUSE_OWNED_TOKEN_AMOUNT_BOUND')).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,guards:r.qualifiedAdministrativeInstructions.filter(i=>i.type.startsWith('LIGHTHOUSE_')),providerReceipt:r.providerReceipt}));result.accountingExperiment.amountGuards={count:newRows.length,canonicalRecords:newRows.filter(r=>r.canonicalRows>0).length,records:newRows};}}
   }
  }
 }
 if(!forward&&['clock','lifecycle'].includes(nonceResearch)){
  const lifecycle=nonceResearch==='lifecycle',previous=parentAudit(ctx,lifecycle?'audit-inventory-v9.json':'audit-inventory-v8.json'),old=previous.report.accountingExperiment;
  const lifecycleRows=[...records.values()].flat().filter(r=>r.trade&&r.mediated?.lifecycleResearch);
  const newKeys=new Set(lifecycleRows.map(r=>json([r.wallet,r.signature,r.slot])));
  const retained=result.accountingExperiment.qualifiedRecords.filter(r=>!newKeys.has(json([r.wallet,r.signature,r.slot])));
  need(old?.version===(lifecycle?'CATEGORY5-LIGHTHOUSE-DIRECT-1':'CATEGORY5-NONCE-MEDIATED-BUY-SELL-1')&&old.journalSha256===st.journalSha256&&old.parentAuditSha256===result.accountingExperiment.parentAuditSha256&&json(ordered(old.qualifiedRecords))===json(ordered(retained)),'previous mediated evidence changed');
  const guards=[...records.values()].flat().filter(r=>r.trade?.executionMode==='DIRECT'&&r.qualifiedAdministrativeInstructions?.some(i=>i.type==='LIGHTHOUSE_ACCOUNTLESS_SLOT_UPPER_BOUND')).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,canonicalRows:r.canonicalRows,status:r.status,side:r.trade.side,cashLamports:r.trade.cashLamports,guards:r.qualifiedAdministrativeInstructions.filter(i=>i.type==='LIGHTHOUSE_ACCOUNTLESS_SLOT_UPPER_BOUND'),providerReceipt:r.providerReceipt}));
  if(lifecycle){
   need(json(ordered(old.lighthouseDirect.records))===json(ordered(guards)),'V9 direct guard evidence changed');
   result.accountingExperiment.lifecycle={count:lifecycleRows.length,canonicalRecords:lifecycleRows.filter(r=>r.canonicalRows>0).length,buys:lifecycleRows.filter(r=>r.trade.side==='buy').length,sells:lifecycleRows.filter(r=>r.trade.side==='sell').length,records:lifecycleRows.map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,side:r.trade.side,status:r.status,canonicalRows:r.canonicalRows,cashLamports:r.trade.cashLamports,lifecycle:r.mediated.lifecycleResearch,proof:r.mediated.eventFeeReconciliation,providerReceipt:r.providerReceipt}))};
  }
  result.accountingExperiment.previousExperimentSha256=previous.hash;
  result.accountingExperiment.lighthouseDirect={records:guards,qualifiedRecords:guards.length,canonicalRecords:guards.filter(r=>r.canonicalRows>0).length,strictRecords:guards.filter(r=>r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE').length,externalPaymentRecords:guards.filter(r=>r.status==='SWAP_WITH_EXTERNAL_TRANSFERS').length};
 }
 const sensitivityWallets=wallets.filter(w=>w.externalPaymentSensitivity);
 const aggregateScenario=field=>{
  const replays=sensitivityWallets.map(w=>w.externalPaymentSensitivity[field]);
  const a={};
  for(const k of ['qualifiedBuys','fullyMatchedSales','mixedBasisSales','unknownBasisSales','unsupportedSwapCandidates','inventoryResets','continuityResets'])a[k]=replays.reduce((n,r)=>n+r[k],0);
  a.walletsWithMatchedSales=replays.filter(r=>r.fullyMatchedSales>0).length;
  a.conditionalMatchedPnlLamports=a.fullyMatchedSales?replays.reduce((n,r)=>n+BigInt(r.conditionalMatchedPnlLamports??'0'),0n).toString():null;
  return a;
 };
 const includingPayments=aggregateScenario('includingPayments'),excludingPayments=aggregateScenario('excludingPayments');
 const recipients=[...paymentRecipients.values()].sort((a,b)=>b.transfers-a.transfers||a.destination.localeCompare(b.destination)).map(g=>({...g,lamports:g.lamports.toString(),wallets:g.wallets.size,purpose:'UNRESOLVED',...documentedRecipient(g.destination)}));
 result.externalPaymentSensitivity={version:'CATEGORY5-EXTERNAL-PAYMENT-SENSITIVITY-1',scope:'HYPOTHETICAL_ACCOUNT_LOCAL_CASH_FLOW_NOT_VERIFIED_SWAP_PROFIT',walletsReplayed:sensitivityWallets.length,admittedPaymentRecords:sensitivityWallets.reduce((n,w)=>n+w.externalPaymentSensitivity.admittedPaymentRecords,0),rejectedPaymentRecords:sensitivityWallets.reduce((n,w)=>n+w.externalPaymentSensitivity.rejectedPaymentRecords,0),observedAdmittedExternalLamports:sensitivityWallets.reduce((n,w)=>n+BigInt(w.externalPaymentSensitivity.observedAdmittedExternalLamports),0n).toString(),includingPayments,excludingPayments,matchedPaymentSensitivityLamports:includingPayments.fullyMatchedSales?(BigInt(excludingPayments.conditionalMatchedPnlLamports)-BigInt(includingPayments.conditionalMatchedPnlLamports)).toString():null,recipientCount:recipients.length,recipients,recipientScope:'OBSERVED_PAYMENT_EVIDENCE_ALL_SELECTED_WALLETS_INCLUDING_PARTIAL_WINDOWS',netProfitVerified:false,note:'Explicit outflows included vs arithmetically excluded; identical matched sale membership in scenarios. Neither scenario verifies payment purpose or wallet net profit. Recipient counts are participant observations, not proof of distinct payments across wallets.'};
 result.recipientAttribution={version:RECIPIENT_REGISTRY_VERSION,registry:RECIPIENT_REGISTRY,groups:summarizeRecipients(recipients),scope:'EXACT_DOCUMENTED_RECIPIENT_ADDRESS_MATCHES_NOT_VERIFIED_PAYMENT_PURPOSE',paymentPurposeVerified:false,submissionRouteVerified:false};
 result.continuations=ctx.continuations;
 result.continuation=ctx.continuation?{...ctx.continuation,sha256:ctx.continuationSha256}:null;
 result.directRejectionShapes=[...rejectionShapes.values()].sort((a,b)=>b.count-a.count);
 result.matchedWallets=wallets.filter(w=>w.inventoryReplay?.fullyMatchedSales>0).map(w=>({wallet:w.wallet,matchedSales:w.inventoryReplay.fullyMatchedSales,unknownSales:w.inventoryReplay.unknownBasisSales,conditionalPnlLamports:w.inventoryReplay.conditionalMatchedPnlLamports}));
 result.addressWindowQualification={selectedWallets:wallets.length,terminalWallets:wallets.filter(w=>w.providerAddressWindowExhausted).length,nonemptyWallets:wallets.filter(w=>w.providerTransactions>0).length,replayedWalletsWithActivity:wallets.filter(w=>w.inventoryReplay&&w.providerTransactions>0).length,excludedFromInventoryReplay:wallets.filter(w=>w.inventoryReplay===null).map(w=>({wallet:w.wallet,pages:w.pages,providerTransactions:w.providerTransactions,terminal:w.providerAddressWindowExhausted,remainingCursor:w.remainingCursor,missingCanonical:w.missingCanonical})),note:'Partial histories remain acquisition observations only. Conditional account-local outcomes are not complete wallet economics.'};
 result.inventoryReplay.inventoryVerified=false;result.inventoryReplay.netProfitVerified=false;
 if(forward){
  result.forwardAnchor=plan.forward;result.journalSha256=st.journalSha256;result.accountingScope='V15_AND_STATE_V2_NEW_WINDOW';
  const complete=Object.values(result.checks).every(Boolean)&&st.unresolved===0&&Object.keys(st.failures).length===0&&st.attempted===st.validPages;
  const eligible=complete?forwardComplex:[];
  const stateCounts={},eventReasons={};for(const r of eligible){add(stateCounts,r.status);for(const e of r.events??[])if(e.reason)add(eventReasons,e.reason)}
  result.forwardQualification={providerWindowChecksPassed:complete,canonicalParticipantCoverage:matched+result.canonical.missingParticipants?matched/(matched+result.canonical.missingParticipants):null,complexRecords:eligible.length,stateCounts,eventReasons,exactCanonicalLegs:eligible.reduce((n,r)=>n+r.events.filter(e=>e.user===r.wallet&&e.status==='EXACT_LIFECYCLE_EVENT_LEG').reduce((a,e)=>a+e.canonicalEventKeys.length,0),0),canonicalCompleteRecords:eligible.filter(r=>r.canonicalExact).length,allNativeBalancesReconciled:eligible.filter(r=>r.allLamportsReconciled).length,cycles:eligible.filter(r=>r.cycle?.status==='EXACT_STATE_SOL_CYCLE').length,coverageComplete:false,statisticalEdgeVerified:false};
  result.forwardComplex=eligible;
  // Exact failed-attempt fee incidence and matched-sale statistics remain
  // separate from incomplete inventory and from complex cycle economics.
  result.forwardActivity=[...forwardActivity].map(([wallet,rs])=>{const p=rs.filter(r=>r.payer&&r.signed),f=p.filter(r=>r.failed);return {wallet,transactions:rs.length,signed:rs.filter(r=>r.signed).length,payerTransactions:p.length,failedPayerTransactions:f.length,activeSlots:new Set(rs.map(r=>r.slot)).size,failedFeeLamports:f.every(r=>r.fee!==null)?f.reduce((n,r)=>n+BigInt(r.fee),0n).toString():null,providerWindowChecksPassed:complete}});
  result.limitations.push('Forward plan uses a checkpoint-bound slot window with a 256-slot lag; provider finalized history is independent of live logs. Window completeness does not prove coverage outside this window, token-account-only history, or restore missing live market receipts. No cross-window strategy inference.');
 }
 immutable(dest,result);console.log(JSON.stringify({...result,wallets:undefined,forwardComplex:undefined,forwardActivity:undefined,accountingExperiment:result.accountingExperiment?{...result.accountingExperiment,ammLifecycle:result.accountingExperiment.ammLifecycle?{...result.accountingExperiment.ammLifecycle,records:result.accountingExperiment.ammLifecycle.records.slice(0,4)}:undefined,ammWsol:result.accountingExperiment.ammWsol?{...result.accountingExperiment.ammWsol,records:result.accountingExperiment.ammWsol.records.slice(0,4)}:undefined,nestedLifecycle:result.accountingExperiment.nestedLifecycle?{...result.accountingExperiment.nestedLifecycle,records:result.accountingExperiment.nestedLifecycle.records.slice(0,4)}:undefined,lifecycle:result.accountingExperiment.lifecycle?{...result.accountingExperiment.lifecycle,records:result.accountingExperiment.lifecycle.records.slice(0,4)}:undefined,lighthouseDirect:result.accountingExperiment.lighthouseDirect?{...result.accountingExperiment.lighthouseDirect,records:result.accountingExperiment.lighthouseDirect.records.slice(0,3)}:undefined,qualifiedRecords:result.accountingExperiment.qualifiedRecords.slice(0,5),qualifiedRecordCount:result.accountingExperiment.qualifiedRecords.length,canonicalQualifiedRecordCount:result.accountingExperiment.qualifiedRecords.filter(r=>r.canonicalRows>0).length}:undefined,directRejectionShapes:result.directRejectionShapes.slice(0,12),externalPaymentSensitivity:{...result.externalPaymentSensitivity,recipients:result.externalPaymentSensitivity.recipients.slice(0,12)}},null,2));
 console.log(JSON.stringify({report:dest,largestWallets:wallets.filter(w=>w.providerTransactions>0).sort((a,b)=>b.providerTransactions-a.providerTransactions).slice(0,5).map(w=>({wallet:w.wallet,providerTransactions:w.providerTransactions,legacyMatchedSales:w.conditionalProfile.matchedSales,legacyUnknownSales:w.conditionalProfile.unknownSales,inventoryReplay:w.inventoryReplay&&{qualifiedBuys:w.inventoryReplay.qualifiedBuys,fullyMatchedSales:w.inventoryReplay.fullyMatchedSales,mixedBasisSales:w.inventoryReplay.mixedBasisSales,unknownBasisSales:w.inventoryReplay.unknownBasisSales,nonzeroOpeningAccounts:w.inventoryReplay.nonzeroOpeningAccounts,conditionalMatchedPnlLamports:w.inventoryReplay.conditionalMatchedPnlLamports}}))},null,2));
}
// Target selection is deterministic by unresolved sales, never by apparent profit.
function qualificationAudit(root,out,mode=false,stateParent=null){
 const latest=mode==='lifecycle',routing=mode===true,stateV2=mode==='state-flow-v2',state=mode==='state-flow'||stateV2,full=mode==='full-flow'||state,flow=mode==='flow'||full,complex=mode==='complex'||flow;
 const ctx=load(root,false),{dir,plan}=ctx,a=parentAudit(ctx,complex?'audit-inventory-v15.json':latest?'audit-inventory-v10.json':routing?'audit-inventory-v7.json':'audit-inventory-v6.json');
 need(out&&!fs.existsSync(path.join(dir,'.collector-lock')),'qualified frozen cohort and output required');
 const dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[plan.source,plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external audit path required');
 const c=canonical(plan),seen=new Map(plan.wallets.map(w=>[w,new Set()])),identities=new Map(),statuses={},reasons={},diagnostics=[];
 let tradeRows=0,participants=0,qualifiedParticipants=0;const routeRecords=[],nonceUnresolved=[],remaining=[],complexRecords=[];
 const st=inspect(ctx,(wallet,item,proof)=>{
  const {sig,tx}=item,k=txKey(sig,tx.slot),observed=c.rows.get(wallet).get(k)??[];
  const hash=sha(json(ordered(tx)));
  need(!identities.has(k)||identities.get(k)===hash,'provider identity conflict');
  identities.set(k,hash);
  if(!observed.length)return;
  need(!seen.get(wallet).has(k),'duplicate canonical participant');
  seen.get(wallet).add(k);tradeRows+=observed.length;participants++;
  const decoded=decodeTransactionEvents(tx),r=nativeRecord(tx,wallet,sig,tx.slot,observed,decoded,{nonceResearch:complex?'amount-guards':latest?'lifecycle':routing});
  add(statuses,r.status);add(reasons,r.qualificationReason??'NO_REASON');
  if(['SINGLE_SWAP_CASH_FLOW_CANDIDATE','MEDIATED_SWAP_CASH_FLOW_CANDIDATE'].includes(r.status)){qualifiedParticipants++;return}
  if(r.status==='SWAP_WITH_EXTERNAL_TRANSFERS')return;
  if(routing){
   const route=passThroughSell(tx,wallet,r,decoded,observed);
   if(route)routeRecords.push({wallet,signature:sig,slot:tx.slot,providerReceipt:proof,...route});
   if(r.qualificationReason==='NONCE_RESEARCH_EVENT_FEE_PROOF_UNSUPPORTED'){
    const e=decoded.events.find(e=>e.program==='pumpfun'&&e.name==='TradeEvent'&&e.fields.user===wallet);
    nonceUnresolved.push({wallet,signature:sig,slot:tx.slot,providerReceipt:proof,side:e?.fields.is_buy?'buy':'sell',fields:e?.fields??null,observedCash:r.walletAndTouchedTokenAccountsLamportDelta,networkFee:tx.meta.fee,outerInstructions:tx.transaction.message.instructions,innerInstructions:tx.meta.innerInstructions});
   }
  }
  if(latest&&['LIFECYCLE_OUTER_EVIDENCE_INCOMPLETE','LIFECYCLE_TOKEN_EVIDENCE_INCOMPLETE','UNCLASSIFIED_DIRECT_INSTRUCTION','UNSUPPORTED_MEDIATED_VENUE','MULTIPLE_OUTER_INSTRUCTIONS'].includes(r.qualificationReason)){
   const msg=tx.transaction.message,m=tx.meta,owned=new Set(r.balance?.tokenDeltas?.flatMap(t=>t.accounts.map(a=>a.address))??[]);
   const changedAccounts=msg.accountKeys.flatMap((k,i)=>owned.has(k.pubkey)&&m.preBalances[i]!==m.postBalances[i]?[{address:k.pubkey,preLamports:String(m.preBalances[i]),postLamports:String(m.postBalances[i]),preTokenBalances:m.preTokenBalances.filter(b=>b.accountIndex===i),postTokenBalances:m.postTokenBalances.filter(b=>b.accountIndex===i)}]:[]);
   const ixShape=i=>({program:i.programId,type:i.parsed?.type??null,depth:i.stackHeight??null,ownedAccountTouch:!!(i.accounts?.some(a=>owned.has(a))||Object.values(i.parsed?.info??{}).some(a=>owned.has(a))),parsed:i.parsed??null,...(!i.parsed?{accounts:i.accounts??[],data:i.data??null}:{})});
   const outer=msg.instructions.map(ixShape),inner=(m.innerInstructions??[]).map(g=>({index:g.index,instructions:g.instructions.map(ixShape)}));
   const events=decoded.events.filter(e=>e.fields.user===wallet&&(e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name))).map(e=>({program:e.program,name:e.name,fields:e.fields}));
   const shapeIx=i=>({program:i.program,type:i.type,depth:i.depth,ownedAccountTouch:i.ownedAccountTouch});
   const shape={reason:r.qualificationReason,side:observed.length===1?observed[0].side:null,outer:outer.map(shapeIx),inner:inner.map(g=>({index:g.index,instructions:g.instructions.map(shapeIx)})),changedAccountCount:changedAccounts.length};
   remaining.push({shape,wallet,signature:sig,slot:tx.slot,providerReceipt:proof,feeLamports:m.fee,cashLamports:r.walletAndTouchedTokenAccountsLamportDelta,events,changedAccounts,outer,inner,preTokenBalances:m.preTokenBalances,postTokenBalances:m.postTokenBalances});
  }
  const shape=qualificationShape(tx,wallet,r,decoded,observed),witness={wallet,signature:sig,slot:tx.slot,providerReceipt:proof};
  if(complex){
   const route=passThroughSell(tx,wallet,r,decoded,observed);
   const changes=(r.balance?.tokenDeltas??[]).filter(t=>t.delta!=='0');
   const events=decoded.events.filter(e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name));
   const category=route?'PROVEN_TRANSACTION_LOCAL_PASS_THROUGH':shape.reason==='TRADE_QUANTITY_MISMATCH'?'TRADE_QUANTITY_MISMATCH':shape.issues.some(x=>['BALANCE_EVIDENCE_ABSENT','TOKEN_EVIDENCE_PARTIAL','COMBINED_CASH_UNAVAILABLE','DECODER_REJECTED','DECODER_TRUNCATED','DECODER_FAILED_INVOCATION'].includes(x))?'EVIDENCE_INCOMPLETE':shape.tradeEvents>1?'MULTI_EVENT':shape.participantTradeEvents!==1?'PARTICIPANT_EVENT_MISMATCH':shape.changedNonNativeMints>1?'MULTI_ASSET':shape.changedNonNativeMints===0?'NO_NET_NON_NATIVE_MOVEMENT':'OTHER_PROOF_GAP';
   const eventEvidence=events.map(e=>({program:e.program,name:e.name,payload:e.payload,fields:e.fields}));
   complexRecords.push({...witness,category,shape,canonical:observed,events:eventEvidence,changedAssets:changes,balance:r.balance,combinedCashLamports:r.walletAndTouchedTokenAccountsLamportDelta,feeLamports:tx.meta.fee,execution:r.execution,route:route??null,...(flow?{flow:transactionFlow(tx,wallet,r,decoded,observed)}:{}),...(full?{economics:complexEconomics(tx,wallet,r,decoded,observed)}:{}),...(state?{stateReplay:replayAccountState(tx,wallet,decoded,observed,{lifecycleV2:stateV2})}:{})});
  }
  diagnostics.push({shape,witness});
 });
 need(st.attempted===a.report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal),'qualification journal incomplete');
 need([...c.rows].every(([w,m])=>seen.get(w).size===m.size)&&participants===a.report.canonical.matchedParticipants&&tradeRows===a.report.canonical.matchedTradeRows&&qualifiedParticipants===a.report.canonicalQualification.qualifiedParticipants&&json(ordered(statuses))===json(ordered(a.report.canonicalQualification.statuses))&&json(ordered(reasons))===json(ordered(a.report.canonicalQualification.reasons)),'canonical qualification differs from selected frozen audit');
 const grouped=groupQualification(diagnostics);
 need(grouped.participantRecords===participants-qualifiedParticipants-(statuses.SWAP_WITH_EXTERNAL_TRANSFERS??0),'rejection partition mismatch');
 const result={version:'CATEGORY5-QUALIFICATION-DIAGNOSTICS-1',scope:'CANONICAL_PARTICIPANT_REJECTIONS_DIAGNOSTIC_ONLY',planSha256:ctx.planSha256,parentAuditSha256:a.hash,journalSha256:st.journalSha256,slotWindow:a.report.slotWindow,canonicalParticipants:participants,canonicalTradeRows:tradeRows,qualifiedParticipants,externalPaymentParticipants:statuses.SWAP_WITH_EXTERNAL_TRANSFERS??0,statuses,reasons,...grouped,auditRpcRequests:0,inventoryVerified:false,netProfitVerified:false,category5Green:false,limitations:['Shape counts are participant observations, not independent transactions. Issues can overlap and are descriptive, not sufficient qualification rules.','Root programs and nested venue calls are instruction evidence, not independent trader or route attribution. No accounting classifications changed.']};
 if(complex){
  need(a.report.accountingExperiment?.version==='CATEGORY5-LIGHTHOUSE-AMOUNT-1'&&a.report.accountingExperiment.journalSha256===st.journalSha256,'V15 journal binding changed');
  need(complexRecords.length===grouped.participantRecords,'complex diagnostic partition mismatch');
  const categories=new Map(),wallets=new Map(),structures=new Map();
  for(const r of complexRecords){
   const g=categories.get(r.category)??{category:r.category,count:0,canonicalRows:0,wallets:new Set(),examples:[]};g.count++;g.canonicalRows+=r.shape.canonicalRows;g.wallets.add(r.wallet);if(g.examples.length<2)g.examples.push({wallet:r.wallet,signature:r.signature,slot:r.slot,providerReceipt:r.providerReceipt});categories.set(r.category,g);
   const w=wallets.get(r.wallet)??{wallet:r.wallet,count:0,categories:{}};w.count++;add(w.categories,r.category);wallets.set(r.wallet,w);
   const shape={category:r.category,signer:r.shape.walletSigner,payer:r.shape.walletFeePayer,canonicalRows:r.shape.canonicalRows,tradeEvents:r.shape.tradeEvents,participantTradeEvents:r.shape.participantTradeEvents,changedNonNativeMints:r.shape.changedNonNativeMints,quoteAssets:r.shape.quoteAssets,outerPrograms:r.shape.outerPrograms,nestedVenueCalls:r.shape.nestedVenueCalls,issues:r.shape.issues};const k=json(shape),v=structures.get(k)??{shape,count:0,example:{wallet:r.wallet,signature:r.signature,slot:r.slot,providerReceipt:r.providerReceipt}};v.count++;structures.set(k,v);
  }
  const routes=complexRecords.filter(r=>r.route),routeTotal=routes.reduce((n,r)=>n+BigInt(r.route.intermediateWsolRaw),0n);
  result.version='CATEGORY5-COMPLEX-TRANSACTION-DIAGNOSTICS-1';result.complexResearch={count:complexRecords.length,canonicalRows:complexRecords.reduce((n,r)=>n+r.shape.canonicalRows,0),uniqueTransactionCount:new Set(complexRecords.map(r=>txKey(r.signature,r.slot))).size,categories:[...categories.values()].map(g=>({...g,wallets:g.wallets.size})).sort((a,b)=>b.count-a.count),wallets:[...wallets.values()].sort((a,b)=>b.count-a.count),structures:[...structures.values()].sort((a,b)=>b.count-a.count),passThrough:{participantRecords:routes.length,intermediateWsolRaw:routeTotal.toString(),notProfit:true},records:complexRecords,accountingChanged:false};
 }
 if(flow){
  const bytes=fs.readFileSync(path.join(dir,'complex-audit-v1.json')),previous=JSON.parse(bytes),prior=previous.complexResearch?.records;
  need(previous.version==='CATEGORY5-COMPLEX-TRANSACTION-DIAGNOSTICS-1'&&previous.parentAuditSha256===a.hash&&previous.journalSha256===st.journalSha256&&Array.isArray(prior)&&json(ordered(prior))===json(ordered(complexRecords.map(({flow,economics,stateReplay,...r})=>r))),'complex baseline changed');
  const classifications={},reasons={},wallets=new Map(),rows=complexRecords.map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,category:r.category,providerReceipt:r.providerReceipt,...r.flow}));
  for(const r of rows){add(classifications,r.classification);add(reasons,r.reason);const w=wallets.get(r.wallet)??{wallet:r.wallet,classifications:{},residualLamports:0n};add(w.classifications,r.classification);if(r.classification==='SIGNED_POSITIVE_SOL_EQUIVALENT_RESIDUAL')w.residualLamports+=BigInt(r.residual.combinedLamportDelta);wallets.set(r.wallet,w)}
  const newRoutes=rows.filter(r=>r.classification==='EXACT_FLAT_INTERMEDIARY_FLOW'&&r.category!=='PROVEN_TRANSACTION_LOCAL_PASS_THROUGH'),oldRoutes=rows.filter(r=>r.category==='PROVEN_TRANSACTION_LOCAL_PASS_THROUGH');
  result.version='CATEGORY5-TRANSACTION-FLOW-1';result.flowResearch={parentComplexSha256:sha(bytes),classifications,reasons,newExactIntermediaryRecords:newRoutes.length,priorPassThroughRecords:oldRoutes.length,priorPassThroughAlsoReconciled:oldRoutes.filter(r=>r.classification==='EXACT_FLAT_INTERMEDIARY_FLOW').length,wallets:[...wallets.values()].map(w=>({...w,residualLamports:w.residualLamports.toString()})),records:rows,accountingChanged:false,netProfitVerified:false};
 }
 if(full){
  const rows=complexRecords.map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,category:r.category,providerReceipt:r.providerReceipt,...r.economics}));
  const capabilities=['graph','intermediary','cycle','fees','events','assets'],counts=Object.fromEntries(capabilities.map(k=>[k,{}]));
  for(const r of rows)for(const k of capabilities)add(counts[k],r[k].status);
  const cycles=rows.filter(r=>r.cycle.status==='EXACT_OBSERVED_SOL_CYCLE'),byWallet=new Map();
  for(const r of cycles){const w=byWallet.get(r.wallet)??{wallet:r.wallet,count:0,positive:0,net:0n};w.count++;w.positive+=r.cycle.positive?1:0;w.net+=BigInt(r.cycle.transactionNetLamports);byWallet.set(r.wallet,w)}
  const eventLegs=rows.flatMap(r=>(r.events.records??[]).filter(e=>e.user===r.wallet&&e.status==='EXACT_PARTICIPANT_LEG').map(e=>({wallet:r.wallet,signature:r.signature,slot:r.slot,...e})));
  const explicitFees=new Map();for(const r of rows)for(const f of r.fees.explicitFees??[]){if(f.endpointReconciled)explicitFees.set(json([r.signature,r.slot,f.order]),{signature:r.signature,slot:r.slot,...f})}
  result.version='CATEGORY5-FULL-COMPLEX-ECONOMICS-1';result.fullResearch={scope:'TRANSACTION_LOCAL_NO_FIFO_ADMISSION',counts,participantRecords:rows.length,uniqueTransactions:new Set(rows.map(r=>txKey(r.signature,r.slot))).size,exactCycleRecords:cycles.length,cycleWallets:[...byWallet.values()].map(w=>({wallet:w.wallet,count:w.count,positive:w.positive,transactionNetLamports:w.net.toString()})),exactParticipantEventLegs:eventLegs.length,uniqueExplicitFeeInstructions:explicitFees.size,explicitFeeInstructions:[...explicitFees.values()],records:rows,accountingChanged:false,netProfitVerified:false};
 }
 if(state){
  const previousPath=fs.realpathSync(stateParent??path.join(dir,'full-flow-audit-20261203-175123.json'));need(path.dirname(previousPath)===dir,'state parent must be in frozen run');const bytes=fs.readFileSync(previousPath),previous=JSON.parse(bytes);
  need(previous.version==='CATEGORY5-FULL-COMPLEX-ECONOMICS-1'&&previous.parentAuditSha256===a.hash&&previous.journalSha256===st.journalSha256&&previous.fullResearch?.records.length===complexRecords.length,'invalid state parent audit');
  const id=r=>json([r.wallet,r.signature,r.slot]),prior=new Map(previous.fullResearch.records.map(r=>[id(r),r]));
  need(prior.size===complexRecords.length&&complexRecords.every(r=>prior.has(id(r))&&json(ordered(prior.get(id(r)).providerReceipt))===json(ordered(r.providerReceipt))),'state parent identity changed');
  const rows=complexRecords.map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,category:r.category,providerReceipt:r.providerReceipt,...r.stateReplay}));
  const statuses={},issueCounts={},eventReasons={},operationCounts={},ownedStatuses={},exactEvents=[],shortfalls=[],lost=[],newState=[],cycleStatuses={},intermediaryStatuses={},cycleRows=[],newCycleRows=[],priorExactEventKeys=new Set(),newEventKeys=new Set();
  for(const r of prior.values())for(const e of r.events.records??[])if(e.user===r.wallet&&e.status==='EXACT_PARTICIPANT_LEG')for(const k of e.canonicalEventKeys)priorExactEventKeys.add(json([r.wallet,r.signature,r.slot,k]));
  for(const r of rows){add(statuses,r.status);add(ownedStatuses,prior.get(id(r)).graph.status+' -> '+r.status);add(cycleStatuses,r.cycle?.status??'UNRESOLVED');add(intermediaryStatuses,r.intermediary?.status??'UNRESOLVED');
   if(r.cycle?.status==='EXACT_STATE_SOL_CYCLE'){const c={wallet:r.wallet,signature:r.signature,slot:r.slot,...r.cycle};cycleRows.push(c);if(prior.get(id(r)).cycle.status!=='EXACT_OBSERVED_SOL_CYCLE')newCycleRows.push(c);}
   for(const x of r.issues??[])add(issueCounts,x.reason);
   for(const x of r.operations??[])add(operationCounts,x.type);
   for(const e of r.events??[]){if(e.user!==r.wallet)continue;if(e.status==='EXACT_LIFECYCLE_EVENT_LEG'){exactEvents.push({wallet:r.wallet,signature:r.signature,slot:r.slot,...e});for(const k of e.canonicalEventKeys)newEventKeys.add(json([r.wallet,r.signature,r.slot,k]))}else add(eventReasons,e.reason)}
   for(const x of r.accounts??[])if(x.unexplainedShortfallRaw)shortfalls.push({wallet:r.wallet,signature:r.signature,slot:r.slot,account:x.account,mint:x.mint,raw:x.unexplainedShortfallRaw,feeVerified:false});
   if(prior.get(id(r)).graph.ownedExact&&!r.ownedExact)lost.push(id(r));if(!prior.get(id(r)).graph.ownedExact&&r.ownedExact)newState.push(id(r));
  }
  result.version=stateV2?'CATEGORY5-ACCOUNT-STATE-RESEARCH-2':'CATEGORY5-ACCOUNT-STATE-RESEARCH-1';result.stateResearch={...(stateV2?{reusedAccountObservations:rows.reduce((n,r)=>n+(r.reusedAccounts?.length??0),0),unanchoredReserveObservations:rows.reduce((n,r)=>n+(r.unanchoredNativeReserveAccounts?.length??0),0),batchSubtransferObservations:rows.reduce((n,r)=>n+(r.transfers??[]).filter(l=>l.batchIndex!==undefined).length,0)}:{}),parentFullAuditSha256:sha(bytes),participantRecords:rows.length,statuses,ownedStatuses,issueCounts,eventReasons,operationCounts,cycleStatuses,intermediaryStatuses,exactStateCycles:cycleRows.length,newStateCycles:newCycleRows.length,exactStateCycleNetLamports:cycleRows.reduce((n,r)=>n+BigInt(r.transactionNetLamports),0n).toString(),cycleRows,exactParticipantEventLegs:exactEvents.length,newCanonicalEventKeys:[...newEventKeys].filter(k=>!priorExactEventKeys.has(k)).length,priorCanonicalEventKeysNotReproducedByState:[...priorExactEventKeys].filter(k=>!newEventKeys.has(k)).length,canonicalEventCompleteRecords:rows.filter(r=>r.canonicalExact).length,newOwnedStateRecords:newState.length,previousGraphExactNotStateExact:lost.length,allLamportsReconciled:rows.filter(r=>r.allLamportsReconciled).length,shortfallAccountObservations:shortfalls.length,shortfallMints:new Set(shortfalls.map(x=>x.mint)).size,explicitFeeObservations:rows.reduce((n,r)=>n+(r.explicitFees?.length??0),0),records:rows,shortfalls,accountingChanged:false,netProfitVerified:false};
 }
 if(latest){
  need(a.report.accountingExperiment?.version==='CATEGORY5-MEDIATED-LIFECYCLE-1'&&a.report.accountingExperiment.journalSha256===st.journalSha256,'V10 journal binding changed');
  const groups=new Map();
  for(const r of remaining){const k=json(r.shape),g=groups.get(k)??{shape:r.shape,count:0,example:{wallet:r.wallet,signature:r.signature,slot:r.slot,providerReceipt:r.providerReceipt}};g.count++;groups.set(k,g)}
  const targets=['LIFECYCLE_OUTER_EVIDENCE_INCOMPLETE','LIFECYCLE_TOKEN_EVIDENCE_INCOMPLETE','UNCLASSIFIED_DIRECT_INSTRUCTION','UNSUPPORTED_MEDIATED_VENUE','MULTIPLE_OUTER_INSTRUCTIONS'];
  need(remaining.length===targets.reduce((n,k)=>n+(reasons[k]??0),0),'target diagnostic partition mismatch');
  result.version='CATEGORY5-REMAINING-QUALIFICATION-1';result.remainingResearch={count:remaining.length,groups:[...groups.values()].sort((a,b)=>b.count-a.count),records:remaining,accountingChanged:false};
 }
 if(routing){
  need(a.report.accountingExperiment?.journalSha256===st.journalSha256,'V7 journal binding changed');
  const groups=new Map();
  for(const r of routeRecords){const k=json([r.wallet,r.executor,r.nextProgram]),g=groups.get(k)??{wallet:r.wallet,executor:r.executor,nextProgram:r.nextProgram,records:0,intermediateWsolRaw:0n};g.records++;g.intermediateWsolRaw+=BigInt(r.intermediateWsolRaw);groups.set(k,g)}
  result.version='CATEGORY5-ROUTING-RESEARCH-1';result.routingResearch={scope:'TRANSACTION_LOCAL_PASS_THROUGH_NOT_WALLET_ROLE',matchedRouteLegs:routeRecords.length,remainingWithoutThisProof:grouped.participantRecords-routeRecords.length,groups:[...groups.values()].map(g=>({...g,intermediateWsolRaw:g.intermediateWsolRaw.toString()})).sort((a,b)=>b.records-a.records),records:routeRecords,nonceUnresolvedCount:nonceUnresolved.length,nonceUnresolved,accountingChanged:false};
 }
 immutable(dest,result);
 const topByReason=grouped.reasons.map(g=>({reason:g.reason,shapes:grouped.shapes.filter(h=>h.shape.reason===g.reason).slice(0,3)}));
 console.log(JSON.stringify({...result,shapes:undefined,shapeCount:grouped.shapes.length,topByReason:routing||latest||complex?undefined:topByReason,stateResearch:state?{...result.stateResearch,records:undefined,shortfalls:undefined,cycleRows:result.stateResearch.cycleRows.slice(0,2)}:undefined,fullResearch:full&&!state?{...result.fullResearch,records:undefined,explicitFeeInstructions:result.fullResearch.explicitFeeInstructions.slice(0,3),examples:result.fullResearch.records.filter(r=>r.cycle.status==='EXACT_OBSERVED_SOL_CYCLE').slice(0,3).map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,cycle:r.cycle})),unresolvedExamples:result.fullResearch.records.filter(r=>r.category==='TRADE_QUANTITY_MISMATCH').map(r=>({wallet:r.wallet,signature:r.signature,slot:r.slot,events:r.events,fees:r.fees,assets:r.assets}))}:undefined,flowResearch:flow&&!state?{...result.flowResearch,records:undefined,examples:result.flowResearch.records.filter(r=>r.classification!=='FLOW_UNRESOLVED').slice(0,4)}:undefined,complexResearch:complex&&!state?{...result.complexResearch,records:undefined,structures:undefined,structureCount:result.complexResearch.structures.length,topStructures:result.complexResearch.structures.slice(0,8),wallets:result.complexResearch.wallets.slice(0,12)}:undefined,remainingResearch:latest?{count:remaining.length,groupCount:result.remainingResearch.groups.length,topGroups:grouped.reasons.map(g=>({reason:g.reason,groups:result.remainingResearch.groups.filter(h=>h.shape.reason===g.reason).slice(0,2)})).filter(g=>g.groups.length)}:undefined,routingResearch:routing?{...result.routingResearch,records:undefined,nonceUnresolved:nonceUnresolved.slice(0,1)}:undefined},null,2));
}

function basisV15Audit(root,finalRoot,out,{replayOnly=false}={}){
 const p=load(root,false),a=parentAudit(p,'audit-inventory-v15.json'),last=load(finalRoot),{plan}=p;
 need(last.plan.selection===BACKFILL_OPEN&&last.plan.parentPlanSha256===p.planSha256&&out,'wrong opening chain or missing output');
 const dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));need(!fs.existsSync(dest)&&[plan.source,plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external basis path required');
 const chain=[];let ctx=last,expected=null;
 for(let depth=0;;depth++){
  need(depth<=2&&ctx.plan.parentPlanSha256===p.planSha256&&ctx.plan.source===plan.source&&ctx.plan.baseline===plan.baseline,'opening ancestry mismatch');
  const name=ctx.plan.selection===BACKFILL_OPEN?'backfill-audit.json':'backfill-audit-v3.json',bytes=fs.readFileSync(path.join(ctx.dir,name)),report=JSON.parse(bytes),hash=sha(bytes);
  need((expected===null||expected===hash)&&report.planSha256===ctx.planSha256&&report.parentPlanSha256===p.planSha256&&report.parentAuditSha256===ctx.plan.parentAuditSha256&&Object.values(report.checks??{}).length===4&&Object.values(report.checks).every(Boolean)&&report.parentSaleComparison?.identityMismatches===0,'unqualified historical backfill');
  const pages=new Map(ctx.plan.targets.map(t=>[t.account,new Map()]));
  const st=inspect(ctx,(account,item,proof)=>{const m=pages.get(account),k=txKey(item.sig,item.tx.slot);need(m&&!m.has(k),'duplicate target receipt');m.set(k,{tx:item.tx,proof:{...proof,segmentPlanSha256:ctx.planSha256}})});
  need(st.attempted===report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal),'backfill journal incomplete');
  chain.unshift({ctx,pages,hash,journalSha256:st.journalSha256});
  if(ctx.plan.selection!==BACKFILL_OPEN)break;
  expected=ctx.plan.previousBackfillAuditSha256;ctx=load(ctx.plan.previousBackfillRoot);
 }
 need(chain[0].ctx.plan.upperSlot===plan.upperSlot,'backfill cutoff mismatch');
 const targets=chain[0].ctx.plan.targets,membership=new Map(targets.map(t=>[t.account,t])),touches=new Map(targets.map(t=>[t.account,new Map()]));
 const st=inspect(p,(wallet,item)=>{for(const t of targets)if(t.wallet===wallet&&item.tx.transaction.message.accountKeys.some(k=>k.pubkey===t.account))touches.get(t.account).set(txKey(item.sig,item.tx.slot),sha(json(ordered(item.tx))))});
 need(st.attempted===a.report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal)&&st.journalSha256===a.report.accountingExperiment.journalSha256,'V15 receipt journal mismatch');
 const c=canonical({...plan,lowerSlot:last.plan.lowerSlot,wallets:[...new Set(targets.map(t=>t.wallet))]}),results=[];
 for(const t of targets){
  const records=new Map(),segments=[];let boundary=plan.upperSlot+1;
  for(const seg of chain){
   if(!seg.pages.has(t.account))break;
   const match=seg.ctx.plan.targets.find(x=>x.account===t.account);
   need(match.wallet===t.wallet&&match.mint===t.mint&&seg.ctx.plan.upperSlot===boundary-1,'target segment identity or continuity mismatch');
   for(const [k,r] of seg.pages.get(t.account)){need(!records.has(k),'target segments overlap');records.set(k,r)}
   segments.push({planSha256:seg.ctx.planSha256,auditSha256:seg.hash,journalSha256:seg.journalSha256,lower:seg.ctx.plan.lowerSlot,upper:seg.ctx.plan.upperSlot});boundary=seg.ctx.plan.lowerSlot;
  }
  let missing=0,conflicts=0,ownerBarriers=0,derivationErrors=0;
  for(const [k,h] of touches.get(t.account)){if(!records.has(k))missing++;else if(sha(json(ordered(records.get(k).tx)))!==h)conflicts++}
  const rows=[];
  for(const [k,{tx,proof}] of records){
   const sig=tx.transaction.signatures[0],observed=c.rows.get(t.wallet).get(k)??[];let e;
   try{e=nativeRecord(tx,t.wallet,sig,tx.slot,observed,decodeTransactionEvents(tx),{nonceResearch:'amount-guards'})}catch{derivationErrors++;e={status:'DERIVATION_ERROR'}}
   if(tx.meta.err===null&&!e.balance?.tokenDeltas?.some(d=>d.mint===t.mint&&d.accounts.some(x=>x.address===t.account))){ownerBarriers++;e={status:'TARGET_OWNERSHIP_OR_BALANCE_UNBOUND'}}
   rows.push({...e,wallet:t.wallet,signature:sig,slot:tx.slot,transactionIndex:tx.transactionIndex,providerReceipt:proof});
  }
  const ledger=replayAccountInventory(rows,{traceAccount:t}),outcomes=ledger.outcomes.filter(o=>o.account===t.account&&o.mint===t.mint&&o.slot>=plan.lowerSlot&&o.slot<=plan.upperSlot);
  const usable=!missing&&!conflicts&&!ownerBarriers&&!derivationErrors&&!ledger.continuityResets&&!ledger.partialEvidenceBarriers&&!ledger.ambiguousOrderBarriers;
  results.push({...t,usable,outcomes,proof:{segments,transactions:records.size,missingOverlap:missing,conflictingOverlap:conflicts,ownerBarriers,derivationErrors,continuityResets:ledger.continuityResets,partialEvidenceBarriers:ledger.partialEvidenceBarriers,ambiguousOrderBarriers:ledger.ambiguousOrderBarriers}});
 }
 const r=mergeV15Basis(a.report,results);r.ancestry={planSha256:p.planSha256,inventorySha256:a.hash,journalSha256:st.journalSha256,cohortSha256:plan.cohortSha256};if(replayOnly)return r;immutable(dest,r);console.log(JSON.stringify({...r,rows:undefined,output:dest},null,2));
}

function completionAudit(root,stateFile,out,{finalRoot=null,basisFile=null}={}){
 const ctx=load(root,false),{dir,plan}=ctx,a=parentAudit(ctx,'audit-inventory-v15.json');
 need(out&&stateFile&&!fs.existsSync(path.join(dir,'.collector-lock')),'frozen completed collection required');
 const dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));need(!fs.existsSync(dest)&&[plan.source,plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external completion path required');
 const readBound=file=>{const p=fs.realpathSync(file);need(path.dirname(p)===dir,'audit must be inside frozen run');const b=fs.readFileSync(p);return {data:JSON.parse(b),hash:sha(b)}};
 const c=readBound(path.join(dir,'complex-audit-v1.json')),f=readBound(path.join(dir,'full-flow-audit-20261203-175123.json')),v=readBound(stateFile);
 need(c.data.version==='CATEGORY5-COMPLEX-TRANSACTION-DIAGNOSTICS-1'&&f.data.version==='CATEGORY5-FULL-COMPLEX-ECONOMICS-1'&&['CATEGORY5-ACCOUNT-STATE-RESEARCH-1','CATEGORY5-ACCOUNT-STATE-RESEARCH-2'].includes(v.data.version)&&f.data.flowResearch.parentComplexSha256===c.hash&&v.data.stateResearch.parentFullAuditSha256===f.hash,'audit ancestry mismatch');
 const observed=canonical(plan),complexRows=c.data.complexResearch.records,fullRows=f.data.fullResearch.records,stateRows=v.data.stateResearch.records;
 const id=r=>json([r.wallet,r.signature,r.slot]),cm=new Map(complexRows.map(r=>[id(r),r])),sm=new Map(stateRows.map(r=>[id(r),r])),fm=new Map(fullRows.map(r=>[id(r),r]));
 need([cm,sm,fm].every(x=>x.size===complexRows.length)&&complexRows.length===a.report.canonicalQualification.statuses.ACCOUNT_CHANGES_ONLY,'complex membership mismatch');
 const activity=new Map(plan.wallets.map(w=>[w,[]])),records=new Map(plan.wallets.map(w=>[w,[]])),seen=new Set(),identities=new Map();
 const st=inspect(ctx,(wallet,item,proof)=>{
  const {sig,tx}=item,k=txKey(sig,tx.slot),hash=sha(json(ordered(tx))),o=observed.rows.get(wallet).get(k)??[];
  need(!identities.has(k)||identities.get(k)===hash,'provider transaction conflict');identities.set(k,hash);
  const keys=tx.transaction.message.accountKeys,dec=decodeTransactionEvents(tx),r=nativeRecord(tx,wallet,sig,tx.slot,o,dec,{nonceResearch:'amount-guards'});
  records.get(wallet).push({...r,wallet,signature:sig,slot:tx.slot,transactionIndex:tx.transactionIndex,providerReceipt:proof,canonicalRows:o.length});
  activity.get(wallet).push({signature:sig,slot:tx.slot,failed:tx.meta.err!==null,signed:keys.some(x=>x.pubkey===wallet&&x.signer===true),payer:keys[0]?.pubkey===wallet,fee:safe(tx.meta.fee)?String(tx.meta.fee):null});
  const ik=json([wallet,sig,tx.slot]),old=cm.get(ik);
  if(!old)return;
  need(!seen.has(ik)&&json(ordered(o))===json(ordered(old.canonical))&&[old,sm.get(ik),fm.get(ik)].every(x=>x&&json(ordered(x.providerReceipt))===json(ordered(proof))),'complex raw witness changed');seen.add(ik);
  const current=replayAccountState(tx,wallet,dec,o,{lifecycleV2:v.data.version==='CATEGORY5-ACCOUNT-STATE-RESEARCH-2'}),{wallet:_,signature:__,slot:___,category:____,providerReceipt:_____,...saved}=sm.get(ik);
  need(json(ordered(current))===json(ordered(saved)),'state replay differs from saved evidence');
 });
 need(st.attempted===a.report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal)&&[c,f,v].every(x=>x.data.planSha256===ctx.planSha256&&x.data.parentAuditSha256===a.hash&&x.data.journalSha256===st.journalSha256)&&a.report.accountingExperiment.journalSha256===st.journalSha256&&seen.size===cm.size,'completion replay binding failed');
 for(const w of a.report.wallets){
  const rows=records.get(w.wallet),keys=new Set(rows.map(r=>txKey(r.signature,r.slot)));
  need(rows.length===w.providerTransactions&&[...observed.rows.get(w.wallet).keys()].every(k=>keys.has(k)),'wallet history mismatch');
  need(json(ordered(replayAccountInventory(rows)))===json(ordered(w.inventoryReplay))&&json(ordered(replayExternalPaymentSensitivity(rows)))===json(ordered(w.externalPaymentSensitivity)),'V15 inventory replay mismatch');
 }
 let base=a.report,basis=null;
 if(finalRoot||basisFile){need(finalRoot&&basisFile,'both basis chain and saved report required');basis=readBound(basisFile);const replay=basisV15Audit(root,finalRoot,out,{replayOnly:true});need(json(ordered(replay))===json(ordered(basis.data)),'basis replay differs from saved evidence');base=applyReplayedBasis(a.report,replay);}
 const result=category5Completion(base,complexRows,fullRows,stateRows,activity);
 if(basis){result.version='CATEGORY5-COMPLETION-READINESS-2';result.profitability.strictScope='V15_ORIGINAL_SALES_WITH_REPLAYED_EARLIER_ACCOUNT_BASIS';result.profitability.originalV15StrictMatched=basis.data.originalMatched;result.profitability.recoveredStrictSales=basis.data.recovered;result.limitations=result.limitations.filter(x=>!x.startsWith('V15 fixed-window inventory'));result.limitations.push('Earlier account basis revalidated against original V15 strict sale membership. External-payment scenarios retain their original fixed-window V15 basis and are not directly comparable to the wider-basis strict scenario. Earlier acquisition fees and other unresolved wallet flows do not establish complete net profit. Forward evidence remains separate.');}
 result.ancestry={planSha256:ctx.planSha256,inventorySha256:a.hash,complexSha256:c.hash,fullSha256:f.hash,stateSha256:v.hash,...(basis?{basisSha256:basis.hash}:{}),journalSha256:st.journalSha256,cohortSha256:plan.cohortSha256};result.replayedInventoryWallets=a.report.wallets.length;
 immutable(dest,result);
 console.log(JSON.stringify({...result,complex:{...result.complex,events:undefined,cycles:undefined,unresolvedCount:result.complex.unresolved.length,unresolved:result.complex.unresolved.slice(0,3)},wallets:undefined,topObservedWallets:result.wallets.filter(w=>w.strict.matched||w.cycles||w.intermediaryRecords).slice(0,12).map(({blocks,...w})=>w),output:dest},null,2));
}

function selectTargets(report,n,selection=BACKFILL_ALL){
 need([BACKFILL_ALL,BACKFILL_OTHER].includes(selection),'unsupported target selection');
 const groups=new Map();
 for(const w of report.wallets??[])for(const o of w.inventoryReplay?.outcomes??[]){
  if(selection===BACKFILL_OTHER&&participantRole(w.wallet)==='DOCUMENTED_PUMP_MAYHEM_SOL_VAULT')continue;
  if(!['UNKNOWN_BASIS','MIXED_UNKNOWN_BASIS'].includes(o.classification))continue;
  need(key(w.wallet)&&key(o.account)&&key(o.mint),'invalid replay identity');
  const k=o.account,g=groups.get(k)??{wallet:w.wallet,account:o.account,mint:o.mint,unknownSales:0,ambiguous:false};
  if(g.wallet!==w.wallet||g.mint!==o.mint)g.ambiguous=true;
  g.unknownSales++;groups.set(k,g);
 }
 return [...groups.values()].filter(t=>!t.ambiguous).sort((a,b)=>b.unknownSales-a.unknownSales||a.account.localeCompare(b.account)).slice(0,n).map(({ambiguous,...t})=>t);
}
function parentAudit(ctx,name='audit-inventory-v1.json'){
 need(/^audit-inventory-v[1-9][0-9]*\.json$/.test(name),'invalid parent inventory audit filename');
 const b=fs.readFileSync(path.join(ctx.dir,name)),report=JSON.parse(b);
 need(report.planSha256===ctx.planSha256&&report.cohortSha256===ctx.plan.cohortSha256&&report.inventoryReplay?.version===INVENTORY_VERSION&&report.checks&&Object.values(report.checks).every(x=>x===true)&&report.acquisition?.unresolvedAttempts===0&&Object.keys(report.acquisition.failures??{}).length===0,'qualified parent inventory audit required');
 if(name!=='audit-inventory-v1.json')need(report.selection===ctx.plan.selection&&report.slotWindow?.lower===ctx.plan.lowerSlot&&report.slotWindow?.upper===ctx.plan.upperSlot&&json(report.wallets?.map(w=>w.wallet))===json(ctx.plan.wallets)&&json(report.continuations??[])===json(ctx.continuations??[])&&report.acquisition.attempted===report.acquisition.validPages&&report.addressWindowQualification?.terminalWallets===ctx.plan.wallets.length,'parent audit scope mismatch');
 return {report,hash:sha(b)};
}
function initBackfill(args){
 const [parentRoot,root,count='3',span='10000',pages='40',mode='all',parentAuditFile='audit-inventory-v1.json']=args;
 need(['all','non-mayhem'].includes(mode),'mode must be all or non-mayhem');
 const selection=mode==='non-mayhem'?BACKFILL_OTHER:BACKFILL_ALL;
 need(parentRoot&&root,'usage: backfill-init PARENT NEW_ROOT [ACCOUNTS=3] [EARLIER_SLOTS=10000] [PAGES_PER_ACCOUNT=40] [all|non-mayhem] [PARENT_AUDIT_FILE]');
 const p=load(parentRoot,false),a=parentAudit(p,parentAuditFile),targets=selectTargets(a.report,int(count,1,8),selection),width=int(span,1,999000),maxPages=int(pages,1,60);
 need(targets.length>0&&p.plan.lowerSlot>=width&&p.plan.upperSlot-p.plan.lowerSlot+width<1000000,'invalid backfill range or empty targets');
 // Revalidate parent page hashes and ensure all selected target accounts appeared in parent raw wallet evidence.
 const witnesses=new Set(),observed=inspect(p,(wallet,item)=>{
  const keys=item.tx.transaction.message.accountKeys;
  for(const t of targets)if(t.wallet===wallet&&keys.some(k=>k.pubkey===t.account))witnesses.add(t.account);
 });
 need(observed.unresolved===0&&Object.keys(observed.failures).length===0&&observed.attempted===a.report.acquisition.attempted&&observed.validPages===a.report.acquisition.validPages&&[...observed.states.values()].every(x=>x.terminal)&&targets.every(t=>witnesses.has(t.account)),'parent raw receipts incomplete');
 const dest=path.resolve(root),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[p.dir,p.plan.source,p.plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external backfill directory required');
 const plan={...p.plan,selection,parentRoot:p.dir,parentPlanSha256:p.planSha256,parentAuditSha256:a.hash,parentAuditFile,targets,wallets:targets.map(t=>t.account),lowerSlot:p.plan.lowerSlot-width,maxPagesPerWallet:maxPages,maxRequests:targets.length*maxPages,estimatedMaxCU:targets.length*maxPages*CU,createdAt:new Date().toISOString()};
 fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'attempts'),{mode:0o700});
 immutable(path.join(dest,'plan.json'),plan);console.log(JSON.stringify(plan,null,2));
}
// Earlier-only extension, selected by unresolved original-sale provenance,
// not by P&L. Only one level of extension is permitted.
function openingTargets(report){
 return report.targets.filter(t=>{
  const r=t.replay,unresolved=r?.originalSalesComparison?.filter(o=>o.originalClassification!=='FULL_KNOWN_ACCOUNT_FIFO'&&o.identityMatched&&o.newClassification!=='FULL_KNOWN_ACCOUNT_FIFO')??[];
  return t.usable&&t.ownerBarriers===0&&t.derivationErrors===0&&r?.continuityResets===0&&r?.partialEvidenceBarriers===0&&r?.targetTrace?.unqualifiedMovements===0&&BigInt(r.targetTrace.firstObservation?.preRaw??'0')>0n&&unresolved.length>0&&unresolved.every(o=>o.unknownBasisOrigins?.length&&o.unknownBasisOrigins.every(x=>x.reason==='NONZERO_FIRST_OBSERVED_BALANCE'&&!x.precedingBarrier))&&r.paymentRecovery?.scenarioMatched===0;
 }).map(t=>({wallet:t.wallet,account:t.account,mint:t.mint,unknownSales:t.unknownSales}));
}
function openingParent(root,depth=0){
 const dir=fs.realpathSync(root),rawPlan=read(path.join(dir,'plan.json'));
 need(isBackfill(rawPlan.selection),'opening parent must be an account backfill');
 const ctx=load(dir,true,depth),b=fs.readFileSync(path.join(dir,rawPlan.selection===BACKFILL_OPEN?'backfill-audit.json':'backfill-audit-v3.json')),report=JSON.parse(b);
 need(report.planSha256===ctx.planSha256&&report.parentPlanSha256===ctx.plan.parentPlanSha256&&report.parentAuditSha256===ctx.plan.parentAuditSha256&&report.slotWindow?.lower===ctx.plan.lowerSlot&&report.slotWindow?.upper===(ctx.plan.selection===BACKFILL_OPEN?load(ctx.plan.parentRoot,false).plan.upperSlot:ctx.plan.upperSlot)&&Object.values(report.checks??{}).length===4&&Object.values(report.checks).every(x=>x===true)&&report.parentSaleComparison?.identityMismatches===0&&report.acquisition?.unresolved===0&&Object.keys(report.acquisition.failures??{}).length===0,'qualified previous backfill required');
 need(json(report.targets.map(({wallet,account,mint,unknownSales})=>({wallet,account,mint,unknownSales})))===json(ctx.plan.targets),'previous target membership mismatch');
 const targets=openingTargets(report);
 need(targets.length>0&&targets.length<=8,'no qualified opening basis targets');
 return {ctx,report,hash:sha(b),targets};
}
function initOpening(args){
 const [previousRoot,root,span='250000',pages='40']=args;
 need(previousRoot&&root,'usage: opening-init PREVIOUS_BACKFILL NEW_ROOT [EARLIER_SLOTS=250000] [PAGES=40]');
 const prior=openingParent(previousRoot),p=prior.ctx.plan,width=int(span,1,749000),maxPages=int(pages,1,60),targets=prior.targets;
 const base=load(p.parentRoot,false);
 if(p.selection===BACKFILL_OPEN)need(openingParent(p.previousBackfillRoot).ctx.plan.selection!==BACKFILL_OPEN,'maximum two earlier segments; preserve unresolved basis');
 const st=inspect(prior.ctx);
 need(st.attempted===prior.report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal),'previous journal incomplete');
 need(p.lowerSlot>=width&&base.plan.upperSlot-p.lowerSlot+width<1000000,'opening extension range exceeds bound');
 const dest=path.resolve(root),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[prior.ctx.dir,p.parentRoot,p.source,p.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external opening directory required');
 const plan={...p,selection:BACKFILL_OPEN,previousBackfillRoot:prior.ctx.dir,previousBackfillPlanSha256:prior.ctx.planSha256,previousBackfillAuditSha256:prior.hash,targets,wallets:targets.map(t=>t.account),lowerSlot:p.lowerSlot-width,upperSlot:p.lowerSlot-1,maxPagesPerWallet:maxPages,maxRequests:targets.length*maxPages,estimatedMaxCU:targets.length*maxPages*CU,createdAt:new Date().toISOString()};
 fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'attempts'),{mode:0o700});
 immutable(path.join(dest,'plan.json'),plan);console.log(JSON.stringify(plan,null,2));
}

function auditBackfill(root,out){
 const ctx=load(root),{plan,dir}=ctx;
 need(isBackfill(plan.selection)&&!fs.existsSync(path.join(dir,'.collector-lock')),'completed token account backfill required');
 const p=load(plan.parentRoot,false),a=parentAudit(p,plan.parentAuditFile),dest=path.resolve(out??path.join(dir,'backfill-audit.json')),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[p.dir,plan.source,plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external audit path required');
 const prior=new Map(plan.targets.map(t=>[t.account,new Map()])),pages=new Map(plan.targets.map(t=>[t.account,new Map()]));
 const parentState=inspect(p,(wallet,item)=>{
  for(const t of plan.targets)if(t.wallet===wallet&&item.tx.transaction.message.accountKeys.some(k=>k.pubkey===t.account))prior.get(t.account).set(txKey(item.sig,item.tx.slot),item.tx);
 });
 need(parentState.unresolved===0&&Object.keys(parentState.failures).length===0&&parentState.attempted===a.report.acquisition.attempted&&parentState.validPages===a.report.acquisition.validPages&&[...parentState.states.values()].every(x=>x.terminal),'parent raw receipts incomplete');
 const opening=plan.selection===BACKFILL_OPEN?openingParent(plan.previousBackfillRoot):null;
 const st=inspect(ctx,(account,item,proof)=>pages.get(account).set(txKey(item.sig,item.tx.slot),{tx:item.tx,proof:{...proof,...(opening?{segmentPlanSha256:ctx.planSha256}:{})}}));
 let retainedRecords=0,retainedAttempts=0;const retainedSegments=[];
 if(opening){
  let ancestor=opening,boundary=plan.upperSlot;
  for(let depth=0;ancestor;depth++){
  need(depth<2&&ancestor.ctx.plan.lowerSlot===boundary+1,'opening segment ancestry gap or depth exceeded');
  const previous=inspect(ancestor.ctx,(account,item,proof)=>{
   if(!pages.has(account))return;
   const m=pages.get(account),k=txKey(item.sig,item.tx.slot);
   need(!m.has(k)&&item.tx.slot>boundary,'opening segments overlap');
   m.set(k,{tx:item.tx,proof:{...proof,segmentPlanSha256:ancestor.ctx.planSha256}});retainedRecords++;
  });
  need(previous.attempted===ancestor.report.acquisition.attempted&&previous.validPages===previous.attempted&&previous.unresolved===0&&Object.keys(previous.failures).length===0&&[...previous.states.values()].every(x=>x.terminal)&&plan.wallets.every(w=>previous.states.has(w)),'previous raw segment incomplete');
  retainedAttempts+=previous.attempted;retainedSegments.push({planSha256:ancestor.ctx.planSha256,auditSha256:ancestor.hash,lower:ancestor.ctx.plan.lowerSlot,upper:ancestor.ctx.plan.upperSlot,attempts:previous.attempted});
  boundary=ancestor.ctx.plan.upperSlot;
  ancestor=ancestor.ctx.plan.selection===BACKFILL_OPEN?openingParent(ancestor.ctx.plan.previousBackfillRoot):null;
  }
  need(boundary===p.plan.upperSlot,'opening ancestry does not reach original cutoff');
 }
 // Read-only canonical join across the wider interval for the wallet owners, not the queried token addresses.
 const c=canonical({...plan,upperSlot:p.plan.upperSlot,wallets:[...new Set(plan.targets.map(t=>t.wallet))]});
 const targets=[];
 for(const t of plan.targets){
  const old=prior.get(t.account),now=pages.get(t.account),state=st.states.get(t.account);
  let missingOverlap=0,conflictingOverlap=0,additionalOverlap=0,earlier=0;
  for(const [k,tx] of old){if(!now.has(k))missingOverlap++;else if(sha(json(ordered(now.get(k).tx)))!==sha(json(ordered(tx))))conflictingOverlap++;}
  for(const [k,{tx}] of now){if(tx.slot<p.plan.lowerSlot)earlier++;else if(!old.has(k))additionalOverlap++;}
  const usable=state.terminal&&missingOverlap===0&&conflictingOverlap===0&&st.unresolved===0&&Object.keys(st.failures).length===0;
  let replay=null,derivationErrors=0,ownerBarriers=0;
  if(usable){
   const records=[];
   for(const [k,{tx,proof}] of now){
    const sig=tx.transaction.signatures[0],observed=c.rows.get(t.wallet).get(k)??[];
    let e;
    try{e=nativeRecord(tx,t.wallet,sig,tx.slot,observed,decodeTransactionEvents(tx));}catch{derivationErrors++;e={status:'DERIVATION_ERROR'}}
    // A successful touch without contemporaneous target ownership evidence is a barrier.
    if(tx.meta.err===null&&!e.balance?.tokenDeltas?.some(d=>d.mint===t.mint&&d.accounts.some(x=>x.address===t.account))){
     ownerBarriers++;e={status:'TARGET_OWNERSHIP_OR_BALANCE_UNBOUND'};
    }
    records.push({...e,wallet:t.wallet,signature:sig,slot:tx.slot,transactionIndex:tx.transactionIndex,providerReceipt:proof});
   }
   if(!derivationErrors){
    const ledger=replayAccountInventory(records,{traceAccount:t}),outcomes=ledger.outcomes.filter(o=>o.account===t.account&&o.mint===t.mint),window=outcomes.filter(o=>o.slot>=p.plan.lowerSlot),original=a.report.wallets.find(w=>w.wallet===t.wallet)?.inventoryReplay?.outcomes?.filter(o=>o.account===t.account&&o.mint===t.mint)??[];
    const bySig=new Map(window.map(o=>[txKey(o.signature,o.slot),o]));
    const originalUnknown=original.filter(o=>o.classification!=='FULL_KNOWN_ACCOUNT_FIFO');
    const sameSale=(old,current)=>current&&old.account===current.account&&old.mint===current.mint&&old.quantityRaw===current.quantityRaw&&old.proceedsLamports===current.proceedsLamports&&old.transactionIndex===current.transactionIndex;
    const comparison=original.map(o=>{
     const current=bySig.get(txKey(o.signature,o.slot));
     const identityMatched=!!sameSale(o,current);
     return {signature:o.signature,slot:o.slot,account:o.account,mint:o.mint,originalClassification:o.classification,newClassification:current?.classification??null,identityMatched,originalPnlLamports:o.conditionalPnlLamports,newPnlLamports:identityMatched?current.conditionalPnlLamports:null,unknownBasisOrigins:current?.unknownBasisOrigins??[]};
    });
    const recovered=comparison.filter(o=>o.identityMatched&&o.originalClassification!=='FULL_KNOWN_ACCOUNT_FIFO'&&o.newClassification==='FULL_KNOWN_ACCOUNT_FIFO');
    const paymentRecovery=compareTargetPaymentRecovery(original,window,replayExternalPaymentSensitivity(records));
    replay={paymentRecovery,scope:ledger.scope,qualifiedBuys:ledger.qualifiedBuys,qualifiedBuysScope:'ALL_WALLET_ACCOUNTS_IN_TARGET_ADDRESS_HISTORY',targetTrace:ledger.targetTrace,originalSalesComparison:comparison,originalUnknownSales:originalUnknown.length,recoveredOriginalSales:recovered.length,originalUnknownSalesNotReproduced:comparison.filter(o=>o.originalClassification!=='FULL_KNOWN_ACCOUNT_FIFO'&&!o.identityMatched).length,windowFullyMatchedSales:window.filter(o=>o.classification==='FULL_KNOWN_ACCOUNT_FIFO').length,windowMixedSales:window.filter(o=>o.classification==='MIXED_UNKNOWN_BASIS').length,windowUnknownSales:window.filter(o=>o.classification==='UNKNOWN_BASIS').length,windowConditionalPnlLamports:window.some(o=>o.conditionalPnlLamports!==null)?window.reduce((n,o)=>n+BigInt(o.conditionalPnlLamports??'0'),0n).toString():null,continuityResets:ledger.continuityResets,partialEvidenceBarriers:ledger.partialEvidenceBarriers,positions:ledger.positions.filter(x=>x.account===t.account&&x.mint===t.mint),outcomes};
   }
  }
  targets.push({...t,participantRole:participantRole(t.wallet),pages:state.pages,transactions:now.size,...(opening?{newSegmentTransactions:state.transactions,retainedSegmentTransactions:now.size-state.transactions}:{}),earlierTransactions:earlier,providerWindowExhausted:state.terminal,overlapExpected:old.size,missingOverlap,conflictingOverlap,additionalOverlap,usable,derivationErrors,ownerBarriers,replay});
 }
 const comparison=targets.flatMap(t=>t.replay?.originalSalesComparison??[]);
 const paymentComparisons=targets.flatMap(t=>t.replay?.paymentRecovery?.comparisons??[]),paymentMatched=paymentComparisons.filter(o=>o.scenarioMatched);
 const paymentRecovery={scope:'SUPPLEMENTARY_SCENARIO_NOT_STRICT_RECOVERY',compared:paymentComparisons.length,scenarioMatched:paymentMatched.length,identityMismatches:paymentComparisons.filter(o=>!o.identityMatched).length,stillUnresolved:paymentComparisons.length-paymentMatched.length,includingPnlLamports:paymentMatched.length?paymentMatched.reduce((n,o)=>n+BigInt(o.includingPnlLamports),0n).toString():null,excludingPnlLamports:paymentMatched.length?paymentMatched.reduce((n,o)=>n+BigInt(o.excludingPnlLamports),0n).toString():null,netProfitVerified:false};
 const report={version:'CATEGORY5-ACCOUNT-BACKFILL-1',selection:plan.selection,planSha256:ctx.planSha256,parentPlanSha256:p.planSha256,parentAuditSha256:a.hash,slotWindow:{lower:plan.lowerSlot,upper:p.plan.upperSlot},...(opening?{openingExtension:{previousBackfillPlanSha256:opening.ctx.planSha256,previousBackfillAuditSha256:opening.hash,newSegment:{lower:plan.lowerSlot,upper:plan.upperSlot},retainedRecords,retainedAttempts,retainedSegments}}:{}),acquisition:{attempted:st.attempted,validPages:st.validPages,estimatedAttemptCU:st.attempted*CU,compressedBytes:st.compressedBytes,unresolved:st.unresolved,failures:st.failures},checks:{allTargetWindowsExhausted:targets.every(t=>t.providerWindowExhausted),allParentTouchesRecovered:targets.every(t=>t.missingOverlap===0),zeroOverlapConflicts:targets.every(t=>t.conflictingOverlap===0),allTargetsReplayed:targets.every(t=>t.replay!==null)},recoveredOriginalSales:targets.reduce((n,t)=>n+(t.replay?.recoveredOriginalSales??0),0),parentSaleComparison:{compared:comparison.length,identityMismatches:comparison.filter(x=>!x.identityMatched).length,previouslyMatchedNowUnmatched:comparison.filter(x=>x.originalClassification==='FULL_KNOWN_ACCOUNT_FIFO'&&(!x.identityMatched||x.newClassification!=='FULL_KNOWN_ACCOUNT_FIFO')).length,previouslyMatchedChangedPnl:comparison.filter(x=>x.originalClassification==='FULL_KNOWN_ACCOUNT_FIFO'&&x.identityMatched&&x.newClassification==='FULL_KNOWN_ACCOUNT_FIFO'&&x.originalPnlLamports!==x.newPnlLamports).length,unresolvedOriginalSales:comparison.filter(x=>x.originalClassification!=='FULL_KNOWN_ACCOUNT_FIFO'&&(!x.identityMatched||x.newClassification!=='FULL_KNOWN_ACCOUNT_FIFO')).length,scope:'COMPARISON_ONLY_NOT_MERGED_LEDGER'},paymentRecovery,targets,inventoryVerified:false,netProfitVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Token-account address history, not all wallet-owned accounts. Provider exhaustion and overlap comparison are not independent lifetime coverage proof.','Account-local conditional FIFO only; missing or unqualified ownership/cash evidence remains a barrier. Earlier window is bounded, not guaranteed to reach original acquisition.','No implied net profit, fees paid by external entities, strategy edge or common ownership.']};
 immutable(dest,report);
 console.log(JSON.stringify({...report,targets:targets.map(({replay,...t})=>({...t,replay:replay&&Object.fromEntries(Object.entries(replay).filter(([k])=>!['outcomes','positions','originalSalesComparison'].includes(k)).map(([k,v])=>[k,k==='paymentRecovery'?{...v,comparisons:undefined}:v]))}))},null,2));
}

// Consolidate original strict sale identities only. Supplementary scenarios
// are kept on the same identity, never added to cohort sensitivity totals.
const saleIdentity=(wallet,o)=>json([wallet,o.signature,o.slot,o.transactionIndex,o.account,o.mint,o.quantityRaw,o.proceedsLamports]);
const saleKey=(wallet,o)=>json([wallet,o.signature,o.slot,o.account,o.mint]);
const FULL='FULL_KNOWN_ACCOUNT_FIFO';
function mergeStrictSale(entry,wallet,o,source){
 need(saleIdentity(wallet,entry.original)===saleIdentity(wallet,o),'consolidated sale identity mismatch');
 need(['FULL_KNOWN_ACCOUNT_FIFO','MIXED_UNKNOWN_BASIS','UNKNOWN_BASIS'].includes(o.classification),'invalid sale classification');
 if(o.classification!==FULL){need(entry.strict.classification!==FULL,'previously matched sale lost');return}
 need(typeof o.conditionalPnlLamports==='string'&&/^-?\d+$/.test(o.conditionalPnlLamports)&&o.knownBasisQuantityRaw===o.quantityRaw&&o.unknownBasisQuantityRaw==='0'&&typeof o.knownConsumedCostLamports==='string'&&BigInt(o.proceedsLamports)-BigInt(o.knownConsumedCostLamports)===BigInt(o.conditionalPnlLamports),'invalid matched cost conservation');
 if(entry.strict.classification===FULL)need(entry.strict.conditionalPnlLamports===o.conditionalPnlLamports,'previously matched sale P&L changed');
 else {entry.strict=o;entry.strictSource=source}
}
function summarizeConsolidated(rows){
 const matched=rows.filter(x=>x.strict.classification===FULL),pnl=matched.map(x=>BigInt(x.strict.conditionalPnlLamports)),holding=matched.map(x=>x.strict.holdingSeconds).filter(safe).sort((a,b)=>a-b);
 const sum=(f)=>matched.length?matched.reduce((n,x)=>n+BigInt(x.strict[f]),0n).toString():null;
 return {originalSales:rows.length,strictMatchedSales:matched.length,strictRecoveredSales:matched.filter(x=>x.original.classification!==FULL).length,strictUnknownSales:rows.filter(x=>x.strict.classification==='UNKNOWN_BASIS').length,strictMixedSales:rows.filter(x=>x.strict.classification==='MIXED_UNKNOWN_BASIS').length,paymentScenarioOnlySales:rows.filter(x=>x.strict.classification!==FULL&&x.paymentScenario).length,unresolvedUnderBoth:rows.filter(x=>x.strict.classification!==FULL&&!x.paymentScenario).length,conditionalMatchedPnlLamports:sum('conditionalPnlLamports'),matchedCostLamports:sum('knownConsumedCostLamports'),matchedProceedsLamports:sum('proceedsLamports'),positiveMatchedSales:pnl.filter(n=>n>0n).length,negativeMatchedSales:pnl.filter(n=>n<0n).length,flatMatchedSales:pnl.filter(n=>n===0n).length,holdingSecondsObserved:holding.length,medianQuantityWeightedLotAgeSeconds:holding.length?(holding[(holding.length-1)>>1]+holding[holding.length>>1])/2:null};
}
function consolidate(finalRoot,out,behavior=false){
 const last=load(finalRoot),p=load(last.plan.parentRoot,false),a=parentAudit(p,last.plan.parentAuditFile);
 need(last.plan.selection===BACKFILL_OPEN&&out,'usage: consolidate FINAL_OPENING_ROOT OUTPUT');
 const dest=path.resolve(out),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[p.dir,p.plan.source,p.plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external consolidation path required');
 const checkJournal=(ctx,report,onTx)=>{
  const st=inspect(ctx,onTx);
  need(st.attempted===report.acquisition.attempted&&st.validPages===st.attempted&&st.unresolved===0&&Object.keys(st.failures).length===0&&[...st.states.values()].every(x=>x.terminal),'consolidation journal incomplete');
  return {attempts:st.attempted,journalSha256:st.journalSha256};
 };
 const activity=new Map(p.plan.wallets.map(w=>[w,[]]));
 const baseJournal=checkJournal(p,a.report,behavior?(wallet,item,proof)=>{
  const tx=item.tx,keys=tx.transaction.message.accountKeys;
  const error=tx.meta.err,ixError=error?.InstructionError,index=Array.isArray(ixError)&&safe(ixError[0])?ixError[0]:null;
  const instruction=index===null?null:tx.transaction.message.instructions[index];
  activity.get(wallet).push({signature:item.sig,slot:tx.slot,blockTime:tx.blockTime,failed:error!==null,signer:keys.some(k=>k.pubkey===wallet&&k.signer===true),feePayer:keys[0]?.pubkey===wallet,feePayerSigner:keys[0]?.signer===true,networkFeeLamports:safe(tx.meta.fee)?String(tx.meta.fee):null,failureShape:error===null?null:{outerInstructionIndex:index,outerProgram:key(instruction?.programId)?instruction.programId:null,error:typeof error==='string'?error:index!==null?ixError[1]:error},providerReceipt:proof});

 }:undefined),sources=[],entries=new Map();
 const baseSource={planSha256:p.planSha256,auditSha256:a.hash};
 for(const w of a.report.wallets)for(const o of w.inventoryReplay?.outcomes??[]){
  const k=saleKey(w.wallet,o);need(!entries.has(k),'duplicate original sale identity');
  entries.set(k,{wallet:w.wallet,original:o,strict:o,strictSource:baseSource,paymentScenario:null});
 }
 const chain=[];
 let ctx=last,expectedHash=null;
 for(let depth=0;;depth++){
  need(depth<=2,'consolidation ancestry depth exceeded');
  const name=ctx.plan.selection===BACKFILL_OPEN?'backfill-audit.json':'backfill-audit-v3.json',b=fs.readFileSync(path.join(ctx.dir,name)),r=JSON.parse(b),hash=sha(b);
  need((expectedHash===null||hash===expectedHash)&&r.planSha256===ctx.planSha256&&r.parentPlanSha256===p.planSha256&&r.parentAuditSha256===a.hash&&r.slotWindow.lower===ctx.plan.lowerSlot&&r.slotWindow.upper===p.plan.upperSlot&&Object.values(r.checks??{}).length===4&&Object.values(r.checks).every(x=>x===true)&&r.parentSaleComparison?.identityMismatches===0&&r.parentSaleComparison?.previouslyMatchedNowUnmatched===0&&r.parentSaleComparison?.previouslyMatchedChangedPnl===0,'unqualified consolidation source');
  need(json(r.targets.map(({wallet,account,mint,unknownSales})=>({wallet,account,mint,unknownSales})))===json(ctx.plan.targets),'source target membership mismatch');
  chain.unshift({report:r,source:{planSha256:ctx.planSha256,auditSha256:hash,...checkJournal(ctx,r)}});
  if(ctx.plan.selection!==BACKFILL_OPEN)break;
  expectedHash=ctx.plan.previousBackfillAuditSha256;ctx=load(ctx.plan.previousBackfillRoot);
 }
 for(const {report:r,source} of chain){
  sources.push(source);
  for(const t of r.targets){
   need(t.usable&&t.derivationErrors===0&&t.ownerBarriers===0&&t.replay&&t.replay.continuityResets===0&&t.replay.partialEvidenceBarriers===0,'unqualified target replay');
   const outcomes=new Map();
   for(const o of t.replay.outcomes){
    if(o.slot<p.plan.lowerSlot)continue;
    const k=saleKey(t.wallet,o);need(!outcomes.has(k),'duplicate backfill sale');outcomes.set(k,o);
   }
   const original=[...entries.values()].filter(e=>e.wallet===t.wallet&&e.original.account===t.account&&e.original.mint===t.mint);
   need(original.length===t.replay.originalSalesComparison.length,'original sale comparison incomplete');
   for(const e of original){
    const o=outcomes.get(saleKey(t.wallet,e.original));
    need(o,'original sale absent from backfill');
    mergeStrictSale(e,t.wallet,o,source);
   }
   for(const q of t.replay.paymentRecovery?.comparisons??[]){
    if(!q.scenarioMatched)continue;
    const e=entries.get(saleKey(t.wallet,q));
    need(e&&q.identityMatched&&e.original.quantityRaw===q.quantityRaw&&e.original.classification!==FULL&&typeof q.includingPnlLamports==='string'&&typeof q.excludingPnlLamports==='string'&&BigInt(q.excludingPnlLamports)>=BigInt(q.includingPnlLamports),'invalid supplementary scenario identity');
    if(e.paymentScenario)need(e.paymentScenario.includingPnlLamports===q.includingPnlLamports&&e.paymentScenario.excludingPnlLamports===q.excludingPnlLamports,'supplementary outcome changed');
    e.paymentScenario={...q,source};
   }
  }
 }
 const rows=[...entries.values()],wallets=a.report.wallets.map(w=>({wallet:w.wallet,participantRole:participantRole(w.wallet),...summarizeConsolidated(rows.filter(e=>e.wallet===w.wallet))}));
 const summary=summarizeConsolidated(rows);
 const targetKeys=new Set(chain[0].report.targets.map(t=>json([t.wallet,t.account,t.mint])));
 const targeted=summarizeConsolidated(rows.filter(e=>e.original.classification!==FULL&&targetKeys.has(json([e.wallet,e.original.account,e.original.mint]))));
 const report={version:'CATEGORY5-CONSOLIDATED-SALES-1',scope:'FROZEN_ORIGINAL_STRICT_SALE_MEMBERSHIP_CONDITIONAL_ACCOUNT_FIFO_NOT_WALLET_NET_PROFIT',base:{...baseSource,...baseJournal,cohortSha256:p.plan.cohortSha256,slotWindow:a.report.slotWindow},sources,summary,targeted,selectedWallets:wallets.length,walletsWithMatchedSales:wallets.filter(w=>w.strictMatchedSales>0).length,wallets,rows,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Only original strict sale membership; no additional historical sales admitted. Supplemental payment scenarios may overlap original cohort sensitivity and are not additive to it.','Audit artifacts and raw journals validated; no independent provider coverage or full wallet ledger. Matched-sale P&L excludes unresolved inventory, other wallet flows and unallocated costs.','Holding time is quantity-weighted lot age per matched sale, summarized by median; not a complete holding-period distribution. No performance consistency or trader independence claim.']};
 if(behavior){const r={...behaviorResearch(report,a.report,activity),base:report.base,sources:report.sources};immutable(dest,r);console.log(JSON.stringify({...r,wallets:r.wallets.filter(w=>w.originalSales>0),largestFailedFeePayers:r.wallets.filter(w=>w.feeEconomics.failedFeePayerTransactions>0).sort((a,b)=>BigInt(a.feeEconomics.observedFailedFeesLamports)>BigInt(b.feeEconomics.observedFailedFeesLamports)?-1:BigInt(a.feeEconomics.observedFailedFeesLamports)<BigInt(b.feeEconomics.observedFailedFeesLamports)?1:a.wallet.localeCompare(b.wallet)).slice(0,10).map(w=>({wallet:w.wallet,feeEconomics:w.feeEconomics}))},null,2));return}
 immutable(dest,report);console.log(JSON.stringify({...report,rows:undefined,wallets:wallets.filter(w=>w.originalSales>0)},null,2));
}

// A documented address is classified narrowly; every other address remains unresolved.
// The role partition is supplementary. Do not mutate the activity cohort or prior audits.
function roleAudit(root,out){
 const ctx=load(root,false),a=parentAudit(ctx),{plan,dir}=ctx;
 need(!fs.existsSync(path.join(dir,'.collector-lock')),'completed parent collection required');
 const st=inspect(ctx);
 need(st.unresolved===0&&Object.keys(st.failures).length===0&&st.validPages===a.report.acquisition.validPages&&[...st.states.values()].every(x=>x.terminal),'parent receipt journal not qualified');
 need(a.report.wallets.length===plan.wallets.length&&json(a.report.wallets.map(w=>w.wallet))===json(plan.wallets),'parent audit wallet membership mismatch');
 const wallets=a.report.wallets.map(w=>{
  const r=w.inventoryReplay,p=w.conditionalProfile;
  need(r?.version===INVENTORY_VERSION&&st.states.get(w.wallet).transactions===w.providerTransactions,'parent wallet evidence mismatch');
  return {wallet:w.wallet,role:participantRole(w.wallet),providerTransactions:w.providerTransactions,matchedCanonical:w.matchedCanonical,cashFlowCandidates:p.cashFlowCandidates,qualifiedBuys:r.qualifiedBuys,fullyMatchedSales:r.fullyMatchedSales,mixedBasisSales:r.mixedBasisSales,unknownBasisSales:r.unknownBasisSales,nonzeroOpeningAccounts:r.nonzeroOpeningAccounts,independentTraderVerified:false,netProfitVerified:false};
 });
 const groups=[];
 for(const role of [...new Set(wallets.map(w=>w.role))]){
  const ws=wallets.filter(w=>w.role===role),g={role,wallets:ws.length,activeWallets:ws.filter(w=>w.providerTransactions>0).length};
  for(const k of ['providerTransactions','matchedCanonical','cashFlowCandidates','qualifiedBuys','fullyMatchedSales','mixedBasisSales','unknownBasisSales','nonzeroOpeningAccounts'])g[k]=ws.reduce((n,w)=>n+w[k],0);
  groups.push(g);
 }
 const targets=selectTargets(a.report,8,BACKFILL_OTHER);
 const report={version:ROLE_VERSION,parentPlanSha256:ctx.planSha256,parentAuditSha256:a.hash,cohortSha256:plan.cohortSha256,roleRegistry:[{address:MAYHEM_VAULT,role:participantRole(MAYHEM_VAULT),sources:['https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/COIN_CREATION.md','https://pump.fun/docs/mayhem-mode-disclaimer','https://github.com/chainstacklabs/pumpfun-cli/blob/main/src/pumpfun_cli/protocol/contracts.py'],basis:'Documented Mayhem SOL vault and launch-issued token allocation; exact address only.'}],groups,wallets,nextUnresolvedRoleBackfillTargets:targets,cohortChanged:false,originalEvidenceRetained:true,independentTraderVerified:false,inventoryVerified:false,netProfitVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Only the documented Mayhem vault is classified here. All other participant roles remain unresolved; non-Mayhem does not mean independent, human, profitable or trader.','Minted inventory is not a market purchase; no zero-cost assumption or inferred economic profit.','Group counts are participant observations, not distinct blockchain transactions or proof of complete account history.']};
 const dest=path.resolve(out??path.join(dir,'role-audit-v1.json')),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&[plan.source,plan.baseline].every(x=>parent!==x&&!parent.startsWith(x+path.sep)),'new external role audit path required');
 immutable(dest,report);
 console.log(JSON.stringify({...report,wallets:undefined,report:dest},null,2));
}

function selfTest(){
 const fc={cutoffSlot:1000,selectedAt:100,deadlineAt:200},snap={maxSlot:3000,asOfMs:150};assert.deepEqual(forwardBounds(fc,snap,100,256),{lower:2645,upper:2744});assert.throws(()=>forwardBounds(fc,snap,100,256,1800));assert.throws(()=>forwardBounds(fc,{...snap,asOfMs:201},100,256));
 const wallet='11111111111111111111111111111111',signature='1'.repeat(64),plan={pageSize:2,lowerSlot:10,upperSlot:20},ticket={id:1,wallet,token:null},state=emptyWallet();
 const tx={slot:20,transactionIndex:1,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true}],instructions:[]}},meta:{err:null}};
 const body=(data,token)=>json({jsonrpc:'2.0',id:1,result:{data,paginationToken:token}});
 assert.equal(validatePage(body([tx],null),ticket,plan,state).terminal,true);
 assert.equal(validatePage(body([tx],'next'),ticket,plan,state).terminal,false);
 assert.throws(()=>validatePage(body([tx,tx],null),ticket,plan,state));
 assert.throws(()=>validatePage(body([{...tx,slot:21}],null),ticket,plan,state));
 assert.throws(()=>validatePage(body([tx],'x'),{...ticket,token:'x'},plan,state));
 assert.throws(()=>validatePage(body([tx],null),{...ticket,wallet:'So11111111111111111111111111111111111111112'},plan,state));
 assert.equal(validatePage(body([],null),ticket,plan,state).terminal,true);
 const sample={wallets:[{wallet,inventoryReplay:{outcomes:[{classification:'UNKNOWN_BASIS',account:wallet,mint:'So11111111111111111111111111111111111111112'},{classification:'FULL_KNOWN_ACCOUNT_FIFO',account:wallet,mint:'So11111111111111111111111111111111111111112'}]}}]};
 assert.equal(selectTargets(sample,1)[0].unknownSales,1);
 const special={wallets:[...sample.wallets,{wallet:MAYHEM_VAULT,inventoryReplay:{outcomes:[{classification:'UNKNOWN_BASIS',account:MAYHEM_VAULT,mint:'So11111111111111111111111111111111111111112'}]}}]};
 assert.equal(selectTargets(special,8,BACKFILL_ALL).length,2);
 assert.equal(selectTargets(special,8,BACKFILL_OTHER).length,1);
 assert.equal(selectTargets(special,8,BACKFILL_OTHER)[0].wallet,wallet);
 assert.equal(participantRole(MAYHEM_VAULT),'DOCUMENTED_PUMP_MAYHEM_SOL_VAULT');
 assert.equal(participantRole(wallet),'UNRESOLVED_PARTICIPANT_ROLE');
 assert.equal(documentedRecipient('9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta').provider,'HELIUS_SENDER');
 assert.equal(documentedRecipient('astra4uejePWneqNaJKuFFA8oonqCE1sqF6b45kDMZm').provider,'ASTRALANE');
 assert.equal(documentedRecipient(wallet).provider,null);
 assert.equal(documentedRecipient('9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta').paymentPurposeVerified,false);
 assert.equal(summarizeRecipients([{destination:wallet,transfers:2,lamports:'42'}])[0].lamports,'42');
 const cohort={wallets:[{wallet:MAYHEM_VAULT},{wallet}]};
 assert.deepEqual(cohortMembers(cohort,COHORT_ALL,2),[MAYHEM_VAULT,wallet]);
 assert.deepEqual(cohortMembers(cohort,COHORT_OTHER,2),[wallet]);
 assert.throws(()=>cohortMembers(cohort,'unrecognized',2));
 const ec={plan:{maxPagesPerWallet:8},continuation:{wallets:[wallet],afterAttempt:142,maxPagesPerWallet:24}};
 assert.equal(pageCap(ec,wallet,142),8);assert.equal(pageCap(ec,wallet,143),24);assert.equal(pageCap(ec,MAYHEM_VAULT,143),8);
 const ec2={...ec,continuations:[{...ec.continuation,sha256:'a'},{wallets:[wallet],afterAttempt:164,maxPagesPerWallet:80,sha256:'b'}]};
 assert.equal(pageCap(ec2,wallet,164),24);assert.equal(pageCap(ec2,wallet,165),80);assert.equal(extensionAt(ec2,164).sha256,'a');assert.equal(extensionAt(ec2,165).sha256,'b');
 assert.throws(()=>validatePage(body([tx],null),{...ticket,wallet:'So11111111111111111111111111111111111111112'},{...plan,selection:'UNKNOWN_BASIS_TOKEN_ACCOUNTS'},state));
 const openingFixture={wallet,account:wallet,mint:wallet,unknownSales:1,usable:true,ownerBarriers:0,derivationErrors:0,replay:{continuityResets:0,partialEvidenceBarriers:0,targetTrace:{unqualifiedMovements:0,firstObservation:{preRaw:'10'}},paymentRecovery:{scenarioMatched:0},originalSalesComparison:[{originalClassification:'UNKNOWN_BASIS',newClassification:'UNKNOWN_BASIS',identityMatched:true,unknownBasisOrigins:[{reason:'NONZERO_FIRST_OBSERVED_BALANCE',precedingBarrier:null}]}]}};
 assert.equal(openingTargets({targets:[openingFixture]}).length,1);
 assert.equal(openingTargets({targets:[{...openingFixture,replay:{...openingFixture.replay,paymentRecovery:{scenarioMatched:1}}}]}).length,0);
 assert.equal(openingTargets({targets:[{...openingFixture,replay:{...openingFixture.replay,targetTrace:{unqualifiedMovements:1,firstObservation:{preRaw:'10'}}}}]}).length,0);
 const originalSale={signature:'s',slot:1,transactionIndex:0,account:'a',mint:'m',quantityRaw:'10',proceedsLamports:'120',classification:'UNKNOWN_BASIS'};
 const entry={original:originalSale,strict:originalSale};
 const recoveredSale={...originalSale,classification:FULL,knownBasisQuantityRaw:'10',unknownBasisQuantityRaw:'0',knownConsumedCostLamports:'100',conditionalPnlLamports:'20',holdingSeconds:5};
 mergeStrictSale(entry,wallet,recoveredSale,{});
 assert.equal(summarizeConsolidated([entry]).strictRecoveredSales,1);
 assert.equal(summarizeConsolidated([entry]).conditionalMatchedPnlLamports,'20');
 assert.throws(()=>mergeStrictSale(entry,wallet,{...recoveredSale,quantityRaw:'11'},{}));
 assert.throws(()=>mergeStrictSale(entry,wallet,originalSale,{}));
 console.log('Alchemy wallet pagination, identity and backfill target tests passed');
}
try{
 const [cmd,...args]=process.argv.slice(2);
 if(cmd==='forward-init')initForward(args);else if(cmd==='forward-audit'){const ctx=load(args[0],false);need(ctx.plan.forward,'forward run required');audit(args[0],args[1],'amount-guards')}else if(cmd==='init')init(args);else if(cmd==='collect')await collect(args[0]);else if(cmd==='continue-init')initContinuation(args[0],args[1]);else if(cmd==='audit')audit(args[0],args[1]);else if(cmd==='audit-mediated')audit(args[0],args[1],true);else if(cmd==='audit-mediated-buy-sell')audit(args[0],args[1],'buy-sell');else if(cmd==='audit-lighthouse')audit(args[0],args[1],'clock');else if(cmd==='audit-lifecycle')audit(args[0],args[1],'lifecycle');else if(cmd==='audit-nested-lifecycle')audit(args[0],args[1],'nested');else if(cmd==='audit-amm-wsol')audit(args[0],args[1],'amm-wsol');else if(cmd==='audit-amm-lifecycle')audit(args[0],args[1],'amm-lifecycle');else if(cmd==='audit-amm-split')audit(args[0],args[1],'amm-split');else if(cmd==='audit-amount-guards')audit(args[0],args[1],'amount-guards');else if(cmd==='backfill-init')initBackfill(args);else if(cmd==='opening-init')initOpening(args);else if(cmd==='backfill-audit')auditBackfill(args[0],args[1]);else if(cmd==='consolidate')consolidate(args[0],args[1]);else if(cmd==='behavior-audit')consolidate(args[0],args[1],true);else if(cmd==='qualification-audit')qualificationAudit(args[0],args[1]);else if(cmd==='routing-audit')qualificationAudit(args[0],args[1],true);else if(cmd==='remaining-audit')qualificationAudit(args[0],args[1],'lifecycle');else if(cmd==='complex-audit')qualificationAudit(args[0],args[1],'complex');else if(cmd==='flow-audit')qualificationAudit(args[0],args[1],'flow');else if(cmd==='full-flow-audit')qualificationAudit(args[0],args[1],'full-flow');else if(cmd==='state-flow-audit')qualificationAudit(args[0],args[1],'state-flow',args[2]);else if(cmd==='state-flow-v2-audit')qualificationAudit(args[0],args[1],'state-flow-v2',args[2]);else if(cmd==='completion-audit')completionAudit(args[0],args[1],args[2]);else if(cmd==='completion-v2-audit')completionAudit(args[0],args[1],args[2],{finalRoot:args[3],basisFile:args[4]});else if(cmd==='basis-v15-audit')basisV15Audit(args[0],args[1],args[2]);else if(cmd==='role-audit')roleAudit(args[0],args[1]);else if(cmd==='--self-test')selfTest();else throw Error('usage: category5-alchemy.mjs forward-init|forward-audit|init|collect|continue-init|audit|audit-mediated|audit-mediated-buy-sell|audit-lighthouse|audit-lifecycle|audit-nested-lifecycle|audit-amm-wsol|audit-amm-lifecycle|audit-amm-split|audit-amount-guards|backfill-init|opening-init|backfill-audit|consolidate|behavior-audit|qualification-audit|routing-audit|remaining-audit|complex-audit|flow-audit|full-flow-audit|state-flow-audit|state-flow-v2-audit|completion-audit|completion-v2-audit|basis-v15-audit|role-audit|--self-test');
}catch(e){console.error(e.message);process.exitCode=1}
