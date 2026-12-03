#!/usr/bin/env node
// Category 5 independent finalized address history, bounded and read-only to the live source.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {need,key,nativeRecord,nativeProfile} from '../mi/category5-wallet.mjs';
import {decodeTransactionEvents} from '../mi/native-decoder.mjs';
import {replayAccountInventory,INVENTORY_VERSION} from '../mi/wallet-account-inventory.mjs';

const VERSION='CATEGORY5-ALCHEMY-1',CU=100,MAX_BODY=32*1024*1024;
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
function init(args){
 const [directory,baseline,root,walletCount='4',pages='2',requests='8',span='10000']=args;
 need(directory&&baseline&&root,'usage: init DIRECTORY BASELINE NEW_ROOT [WALLETS=4] [PAGES_PER_WALLET=2] [MAX_REQUESTS=8] [SLOT_SPAN=10000]');
 const source=fs.realpathSync(directory),base=fs.realpathSync(baseline),dest=path.resolve(root),parent=fs.realpathSync(path.dirname(dest));
 need(!fs.existsSync(dest)&&parent!==source&&!parent.startsWith(source+path.sep)&&parent!==base&&!parent.startsWith(base+path.sep),'new external evidence directory required');
 const {report,cohort,hash}=verifyBaseline(base),n=int(walletCount,1,64),p=int(pages,1,100),max=int(requests,1,512),width=int(span,1,1000000);
 need(max<=n*p&&max>=n,'request budget must allow one page per wallet and not exceed planned pages');
 const upper=cohort.cutoffSlot;need(safe(upper)&&upper>=width,'invalid historical slot bound');
 const plan={version:VERSION,source,baseline:base,cohortSha256:hash,baselineCursor:cohort.cursor,baselineCheckpointHash:cohort.checkpointHash,baselineSource:report.snapshot.source,selection:'FIRST_N_FROZEN_ACTIVITY_COHORT_NOT_PROFIT_RANKING',wallets:cohort.wallets.slice(0,n).map(w=>w.wallet),lowerSlot:upper-width+1,upperSlot:upper,maxPagesPerWallet:p,maxRequests:max,estimatedMaxCU:max*CU,pageSize:100,createdAt:new Date().toISOString()};
 fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'attempts'),{mode:0o700});
 immutable(path.join(dest,'plan.json'),plan);console.log(JSON.stringify(plan,null,2));
}
function load(root){
 const dir=fs.realpathSync(root),planBytes=fs.readFileSync(path.join(dir,'plan.json')),plan=JSON.parse(planBytes),v=verifyBaseline(plan.baseline);
 need(plan.version===VERSION&&plan.cohortSha256===v.hash&&plan.baselineCursor===v.cohort.cursor&&plan.baselineCheckpointHash===v.cohort.checkpointHash&&plan.baselineSource===v.report.snapshot.source&&plan.upperSlot===v.cohort.cutoffSlot&&safe(plan.lowerSlot)&&plan.lowerSlot<=plan.upperSlot&&plan.upperSlot-plan.lowerSlot<1000000,'plan baseline changed');
 need(Array.isArray(plan.wallets)&&plan.wallets.length>=1&&plan.wallets.length<=64&&json(plan.wallets)===json(v.cohort.wallets.slice(0,plan.wallets.length).map(w=>w.wallet)),'plan wallet membership changed');
 int(plan.maxPagesPerWallet,1,100);int(plan.maxRequests,1,512);need(plan.estimatedMaxCU===plan.maxRequests*CU&&plan.pageSize===100,'plan budget changed');
 return {dir,plan,planSha256:sha(planBytes),attempts:path.join(dir,'attempts')};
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
  need(present||owned,'unbound address-history result');
  prev={slot,index};validated.push({sig,tx,present,owned});
 }
 // A full page without a token is ambiguous even if the provider omitted its cursor.
 return {validated,token,last:prev,terminal:token===null&&list.length<plan.pageSize,ambiguousEnd:token===null&&list.length===plan.pageSize};
}
function emptyWallet(){return {pages:0,token:null,terminal:false,ambiguousEnd:false,last:null,tokens:new Set(),signatures:new Set(),transactions:0}}
function inspect(ctx,onTx=()=>{}){
 const {plan,attempts,planSha256}=ctx,states=new Map(plan.wallets.map(w=>[w,emptyWallet()]));
 const files=fs.readdirSync(attempts).filter(n=>/^\d{6}\.request\.json$/.test(n)).sort();
 need(files.length<=plan.maxRequests,'persisted request budget exceeded');
 let validPages=0,unresolved=0,compressedBytes=0;const failures={};
 for(let i=0;i<files.length;i++){
  const id=i+1,prefix=String(id).padStart(6,'0');
  need(files[i]===prefix+'.request.json','attempt journal discontinuity');
  const ticket=read(path.join(attempts,files[i])),s=states.get(ticket.wallet);
  need(s&&ticket.id===id&&ticket.planSha256===planSha256&&ticket.page===s.pages+1&&ticket.token===s.token&&json(ticket.request)===json({jsonrpc:'2.0',id,method:'getTransactionsForAddress',params:[ticket.wallet,config(plan,ticket.token)]})&&!s.terminal&&!s.ambiguousEnd&&s.pages<plan.maxPagesPerWallet,'request journal provenance mismatch');
  const p=path.join(attempts,prefix+'.result.json');
  if(!fs.existsSync(p)){unresolved++;continue}
  const result=read(p);need(result.id===id&&result.planSha256===planSha256,'result provenance mismatch');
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
 return {states,attempted:files.length,validPages,unresolved,failures,compressedBytes};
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
  while(id<plan.maxRequests){
   const available=[...st.states].filter(([,s])=>!s.terminal&&!s.ambiguousEnd&&s.pages<plan.maxPagesPerWallet).sort((a,b)=>a[1].pages-b[1].pages);
   if(!available.length)break;
   const [wallet,s]=available[0],ticket={id:++id,planSha256,wallet,page:s.pages+1,token:s.token,at:new Date().toISOString()};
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
  need(checkpoint.source===plan.baselineSource&&checkpoint.cursor>=plan.baselineCursor,'canonical projection changed source');
  const q=db.prepare(`SELECT t.wallet,t.mint,t.side,t.slot,t.base_raw AS baseRaw,t.quote_raw AS quoteRaw,t.quote_symbol AS quoteSymbol,t.key AS eventKey,e.signature,e.program,json_extract(e.body,'$.payload') AS payload,e.state,e.receipt_id AS eventReceipt,t.receipt_id AS tradeReceipt,e.slot AS eventSlot FROM trade t LEFT JOIN event e ON e.key=t.key WHERE t.slot>=? AND t.slot<=? AND t.receipt_id<=? AND t.wallet IN (${plan.wallets.map(()=>'?').join(',')})`);
  let n=0;
  for(const row of q.iterate(plan.lowerSlot,plan.upperSlot,plan.baselineCursor,...plan.wallets)){
   need(++n<=500000&&row.state==='TRADE'&&row.eventReceipt===row.tradeReceipt&&row.eventSlot===row.slot&&key(row.signature,64)&&typeof row.payload==='string','invalid or oversized canonical join');
   const m=rows.get(row.wallet),k=txKey(row.signature,row.slot);if(!m.has(k))m.set(k,[]);m.get(k).push(row);
  }
  db.exec('COMMIT');return {rows,checkpoint};
 }finally{db.close()}
}
function audit(root,out){
 const ctx=load(root),{dir,plan}=ctx;
 need(!fs.existsSync(path.join(dir,'.collector-lock')),'stop Alchemy acquisition before audit (Helius can remain running)');
 const dest=path.resolve(out??path.join(dir,'audit.json')),parent=fs.realpathSync(path.dirname(dest));
 need(parent!==plan.source&&!parent.startsWith(plan.source+path.sep)&&parent!==plan.baseline&&!parent.startsWith(plan.baseline+path.sep)&&!fs.existsSync(dest),'new external audit path required');
 const c=canonical(plan),records=new Map(plan.wallets.map(w=>[w,[]])),identity=new Map(),conflicts=new Set(),statuses={},reasons={};
 let matched=0,extra=0,direct=0,mediated=0,usdc=0,errors=0,failed=0;
 const st=inspect(ctx,(wallet,item,proof)=>{
  const {sig,tx}=item,k=txKey(sig,tx.slot),hash=sha(json(ordered(tx)));
  if(identity.has(k)&&identity.get(k)!==hash)conflicts.add(k);else identity.set(k,hash);
  const observed=c.rows.get(wallet).get(k)??[];
  matched+=Number(observed.length>0);extra+=Number(!observed.length);
  let e;
  try{e=nativeRecord(tx,wallet,sig,tx.slot,observed,decodeTransactionEvents(tx))}
  catch{e={status:'DERIVATION_ERROR'};}
  records.get(wallet).push({...e,wallet,signature:sig,slot:tx.slot,transactionIndex:tx.transactionIndex,providerReceipt:proof,canonicalRows:observed.length});
 });
 const wallets=[];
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
   direct+=Number(r.status==='SINGLE_SWAP_CASH_FLOW_CANDIDATE');mediated+=Number(r.status==='MEDIATED_SWAP_CASH_FLOW_CANDIDATE');usdc+=Number(!!r.usdcAccountFlow);
   failed+=Number(r.status==='FAILED_TRANSACTION');errors+=Number(r.status==='DERIVATION_ERROR');
  }
  const profile=nativeProfile(rows);
  const inventoryReplay=state.terminal&&missingCanonical===0&&rows.every(r=>!['DERIVATION_ERROR','CONFLICTING_PROVIDER_TRANSACTION'].includes(r.status))?replayAccountInventory(rows):null;
  wallets.push({wallet,pages:state.pages,providerTransactions:state.transactions,providerAddressWindowExhausted:state.terminal,ambiguousEnd:state.ambiguousEnd,remainingCursor:state.token!==null,matchedCanonical,missingCanonical,matchedRows,missingRows,conditionalProfile:profile,inventoryReplay,historyComplete:false,inventoryVerified:false,netProfitVerified:false});
 }
 const result={version:VERSION,planSha256:ctx.planSha256,baseline:plan.baseline,cohortSha256:plan.cohortSha256,slotWindow:{lower:plan.lowerSlot,upper:plan.upperSlot},projectionReadCheckpoint:c.checkpoint,acquisition:{attempted:st.attempted,validPages:st.validPages,unresolvedAttempts:st.unresolved,failures:st.failures,estimatedAttemptCU:st.attempted*CU,compressedBytes:st.compressedBytes,providerParticipantTransactions:matched+extra,uniqueSignatureSlotPairs:identity.size,duplicateParticipantOccurrences:matched+extra-identity.size},canonical:{matchedParticipants:matched,missingParticipants:wallets.reduce((n,w)=>n+w.missingCanonical,0),additionalAddressTransactions:extra,matchedTradeRows:wallets.reduce((n,w)=>n+w.matchedRows,0),missingTradeRows:wallets.reduce((n,w)=>n+w.missingRows,0)},statuses,reasons,qualification:{direct,mediated,usdc,failed,derivationErrors:errors,conflictingTransactions:conflicts.size},wallets,checks:{validProviderPages:st.validPages>0,allSelectedWalletsObserved:wallets.every(w=>w.pages>0),allAddressWindowsExhausted:wallets.every(w=>w.providerAddressWindowExhausted),allKnownCanonicalParticipantsRecovered:wallets.every(w=>w.missingCanonical===0),zeroConflicts:conflicts.size===0,zeroDerivationErrors:errors===0},coverageComplete:false,inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Separate compressed immutable provider page receipts; logical dedup by signature and slot, not physical dedup across provider pages. No copy of the canonical database or live archive.','Address-index results may omit token-account-only and off-index activity; terminal pagination is not independent proof of complete owned-account history.','Canonical join is current read-only projection bounded to baseline receipt and slot limits, not a historical database snapshot.','Conditional SOL accounting only; missing canonical observations invalidate inventory basis. No lifetime net profit, strategy or execution qualification.','CU estimate uses published per-method cost, not actual dashboard billing; provider account quota is independent of this local run cap.']};
 result.inventoryReplay={version:INVENTORY_VERSION,scope:'CONDITIONAL_ACCOUNT_LOCAL_NOT_COMPLETE_WALLET',walletsReplayed:wallets.filter(w=>w.inventoryReplay!==null).length};
 for(const k of ['qualifiedBuys','fullyMatchedSales','mixedBasisSales','unknownBasisSales','unsupportedSwapCandidates','nonzeroOpeningAccounts','continuityResets','inventoryResets','partialEvidenceBarriers','ambiguousOrderBarriers'])result.inventoryReplay[k]=wallets.reduce((n,w)=>n+(w.inventoryReplay?.[k]??0),0);
 result.inventoryReplay.walletsWithMatchedSales=wallets.filter(w=>(w.inventoryReplay?.fullyMatchedSales??0)>0).length;
 result.inventoryReplay.inventoryVerified=false;result.inventoryReplay.netProfitVerified=false;
 immutable(dest,result);console.log(JSON.stringify({...result,wallets:undefined},null,2));
 console.log(JSON.stringify({report:dest,largestWallets:wallets.filter(w=>w.providerTransactions>0).sort((a,b)=>b.providerTransactions-a.providerTransactions).slice(0,5).map(w=>({wallet:w.wallet,providerTransactions:w.providerTransactions,legacyMatchedSales:w.conditionalProfile.matchedSales,legacyUnknownSales:w.conditionalProfile.unknownSales,inventoryReplay:w.inventoryReplay&&{qualifiedBuys:w.inventoryReplay.qualifiedBuys,fullyMatchedSales:w.inventoryReplay.fullyMatchedSales,mixedBasisSales:w.inventoryReplay.mixedBasisSales,unknownBasisSales:w.inventoryReplay.unknownBasisSales,nonzeroOpeningAccounts:w.inventoryReplay.nonzeroOpeningAccounts,conditionalMatchedPnlLamports:w.inventoryReplay.conditionalMatchedPnlLamports}}))},null,2));
}
function selfTest(){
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
 console.log('Alchemy wallet pagination and identity tests passed');
}
try{
 const [cmd,...args]=process.argv.slice(2);
 if(cmd==='init')init(args);else if(cmd==='collect')await collect(args[0]);else if(cmd==='audit')audit(args[0],args[1]);else if(cmd==='--self-test')selfTest();else throw Error('usage: category5-alchemy.mjs init|collect|audit|--self-test');
}catch(e){console.error(e.message);process.exitCode=1}
