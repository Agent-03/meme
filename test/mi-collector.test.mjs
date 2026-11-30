import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,appendFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MarketJournal,safeDay} from '../mi/journal.mjs';
import {DailyUsageBudget} from '../mi/daily-budget.mjs';
import {PROGRAMS,HeliusCollector,hashSignature,
 instructionHints,summarizeTransaction} from '../mi/helius-collector.mjs';

const SIG='3'.repeat(88);
class FakeSocket{
 constructor(){this.handlers=new Map();this.sent=[]}
 addEventListener(type,cb){
  if(!this.handlers.has(type))this.handlers.set(type,[]);
  this.handlers.get(type).push(cb)
 }
 emit(type,value){
  for(const cb of this.handlers.get(type)||[])
   cb(type==='message'?{data:JSON.stringify(value)}:{})
 }
 send(message){this.sent.push(JSON.parse(message))}
 close(){this.emit('close')}
}
function fakeJournal(){
 const events=[];
 return {events,append(e){events.push(e);return true},
  status(){return {persisted:events.length,lost:0,pending:0,lastError:null}},
  async close(){return this.status()}}
}
function log(sig,sub=9001,slot=123,logs=[
 'Program '+(sub===9002?PROGRAMS.pumpswap:PROGRAMS.pumpfun)+' invoke [1]',
 'Program log: Instruction: Buy'
]){
 return {jsonrpc:'2.0',method:'logsNotification',params:{
  subscription:sub,result:{context:{slot},value:{
   signature:sig,err:null,logs}}}}
}
function setup(opts={}){
 const journal=fakeJournal(),ws=new FakeSocket();
 const c=new HeliusCollector({
  journal,apiKey:'TEST_KEY_PLEASE_DO_NOT_LOG_012345',
  wsFactory:()=>ws,now:()=>1800000000000,config:opts,budget:opts.budget,
  fetchFn:opts.fetchFn||fetch
 });
 c.start();ws.emit('open');
 assert.equal(ws.sent.length,2);
 for(const [i,req] of ws.sent.entries()){
  assert.equal(req.method,'logsSubscribe');
  assert.equal(req.params[0].mentions.length,1);
  assert.ok(Object.values(PROGRAMS).includes(req.params[0].mentions[0]));
  ws.emit('message',{jsonrpc:'2.0',id:req.id,result:9001+i});
 }
 assert.equal(c.status().connectionState,'ACTIVE');
 return {c,ws,journal};
}
test('Helius API key is private and WS subscribes to exactly two program IDs',async()=>{
 const {c,ws,journal}=setup();
 const status=JSON.stringify(c.status());
 assert.doesNotMatch(status,/TEST_KEY_PLEASE_DO_NOT_LOG/);
 assert.equal(c.status().subscriptions.length,2);
 assert.equal(journal.events.filter(x=>x.type==='subscription_confirmed').length,2);
 assert.equal(c.status().quota.actualCreditsRemaining,null);
 await c.stop();
});
test('program receipt preserves logs, observed slot, hints, provider time unknown and source uniqueness',async()=>{
 const {c,ws,journal}=setup();
 ws.emit('message',log(SIG));
 ws.emit('message',log(SIG));
 ws.emit('message',log(SIG,9002));
 const status=c.status();
 assert.equal(status.counters.observations,2);
 assert.equal(status.counters.uniqueSignatures,1);
 assert.equal(status.counters.duplicateProgramReceipts,1);
 assert.equal(status.programs[0].observations,1);
 assert.equal(status.programs[1].observations,1);
 assert.equal(journal.events.filter(e=>e.type==='program_log').length,2);
 const receipt=journal.events.find(e=>e.type==='program_log');
 assert.equal(receipt.slot,123);
 assert.equal(receipt.providerBlockTime,null);
 assert.equal(receipt.instructionHints[0],'Buy');
 assert.equal(receipt.classification,'SUCCESSFUL_PROGRAM_INVOCATION');
 assert.equal(receipt.logRetention,'FULL');
 assert.equal(status.counters.successfulInvocations,2);
 assert.equal(receipt.coverageComplete,true);
 assert.ok(!('marketCap' in receipt));
 assert.ok(!('price' in receipt));
 await c.stop();
});
test('reconnect records coverage gap instead of treating source silence as zero trades',async()=>{
 const {c,ws,journal}=setup();
 // Prevent scheduled timer from spawning another WebSocket in the unit test.
 ws.emit('close');
 assert.equal(c.status().connectionState,'DISCONNECTED');
 assert.equal(c.status().counters.connectionGaps,1);
 assert.ok(c.status().gapOpenSince!==null);
 assert.equal(journal.events.filter(e=>e.type==='coverage_gap_open').length,1);
 await c.stop();
});
test('mere address mentions and failed target calls never schedule token RPC',async()=>{
 const {c,ws,journal}=setup({sampleEvery:1,createSampleEvery:1});
 ws.emit('message',log(SIG,9001,200,['Program log: Instruction: Buy']));
 const failure=log('6'.repeat(88),9001,201,[
  'Program '+PROGRAMS.pumpfun+' invoke [1]',
  'Program log: Instruction: Sell',
  'Program '+PROGRAMS.pumpfun+' failed']);
 failure.params.result.value.err={InstructionError:[1,{Custom:1}]};
 ws.emit('message',failure);
 assert.equal(c.rpcQueue.length,0);
 assert.equal(c.counters.mentionOnly,1);
 assert.equal(c.counters.failedInvocations,1);
 assert.equal(journal.events.filter(x=>x.type==='program_log'&&
  x.logRetention==='COMPACT_MENTION_OR_FAILURE').length,2);
 await c.stop();
});
test('RPC enrichment is sample-bounded, preserves raw confirmed transaction and never calls a trade route',async()=>{
 const called=[];
 const tx={slot:8123,blockTime:1799999999,transaction:{
  signatures:[SIG],message:{accountKeys:[
   {pubkey:PROGRAMS.pumpfun,signer:false},{pubkey:'4'.repeat(44),signer:true}]}},
  meta:{err:null,fee:5000,preTokenBalances:[],
   postTokenBalances:[{mint:'5'.repeat(44)}],innerInstructions:[]}};
 const fetchFn=async(url,opts)=>{
  called.push({url,opts});
  return {ok:true,text:async()=>JSON.stringify({jsonrpc:'2.0',result:tx})};
 };
 const {c,ws,journal}=setup({sampleEvery:1,rpcPerMinute:30,rpcDailyCap:1,fetchFn});
 ws.emit('message',log(SIG));
 assert.equal(c.rpcQueue.length,1);
 c.rpcQueue[0].readyAt=0;
 c.lastRpcAt=0;
 await c.tickRpc();
 assert.equal(c.status().counters.rpcRequests,1);
 assert.equal(c.status().counters.transactionDetails,1);
 assert.equal(c.status().counters.realOrders,undefined);
 assert.equal(c.status().quota.rpcCallsToday,1);
 assert.equal(c.status().quota.actualCreditsRemaining,null);
 assert.equal(called.length,1);
 assert.equal(JSON.parse(called[0].opts.body).method,'getTransaction');
 assert.equal(JSON.parse(called[0].opts.body).params[1].maxSupportedTransactionVersion,1);
 assert.equal(JSON.stringify(c.status()).includes('TEST_KEY_PLEASE_DO_NOT_LOG'),false);
 const detail=journal.events.find(x=>x.type==='transaction_detail');
 assert.equal(detail.rawTransaction.slot,8123);
 assert.deepEqual(detail.summary.observedTokenMints,['5'.repeat(44)]);
 assert.equal(detail.classification,'RECEIVED_RPC_TRANSACTION_NOT_TRADE_DECODING');
 ws.emit('message',log('6'.repeat(88),9001,124));
 assert.equal(c.rpcQueue.length,0,'daily cap prevents unbounded RPC calls');
 assert.ok(c.counters.rpcSkippedBudget>=1);
 await c.stop();
});
test('legacy session cap ignored; collection and reconnect continue',async()=>{
 const {c,ws,journal}=setup({wssSessionMbCap:16});
 try{
  c.counters.sourceByteCount=16*1048576-2;
  ws.emit('message',log(SIG));
  assert.equal(c.status().connectionState,'ACTIVE');
  assert.equal(c.status().quota.wssBudgetPaused,false);
  assert.equal(c.status().quota.wssReceivedBytesCapPerProcess,null);
  assert.equal(c.status().quota.wssBandwidthPolicy,'UNLIMITED_LOCAL');
  assert.equal(c.status().counters.connectionGaps,0);
  assert.equal(c.status().counters.observations,1);
  assert.equal(journal.events.filter(x=>x.type==='program_log').length,1);
  ws.emit('close');
  assert.equal(c.status().connectionState,'DISCONNECTED');
  assert.ok(c.reconnectTimer);
 }finally{await c.stop()}
});
test('persisted daily bytes above old ceiling do not block startup; RPC caps remain',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-unlimited-')),file=join(dir,'ledger.json');
 const opts={file,dailyMb:1,now:()=>1800000000000,rpcDailyCap:1};
 let c;
 try{
  const first=new DailyUsageBudget(opts);
  assert.equal(first.observeBytes(25*1024**3),true);
  assert.equal(first.recordRpc(),true);first.close();
  const budget=new DailyUsageBudget(opts);
  const old=budget.bytes;
  assert.equal(old,25*1024**3);assert.equal(budget.canRpc(),false);
  const x=setup({budget});c=x.c;
  x.ws.emit('message',log(SIG));
  assert.equal(c.status().connectionState,'ACTIVE');
  assert.equal(c.status().counters.observations,1);
  assert.ok(budget.bytes>old);
  assert.equal(budget.status().receivedBytesCap,null);
  assert.equal(budget.status().paused,false);
  assert.equal(budget.canRpc(),false);
 }finally{await c?.stop();await rm(dir,{recursive:true,force:true})}
});
test('usage ledger write failure is reported without disabling WebSocket ingestion',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-usage-error-'));let c;
 try{
  const budget=new DailyUsageBudget({file:join(dir,'missing','ledger.json'),now:()=>1800000000000});
  budget.file=dir;
  const x=setup({budget});c=x.c;
  x.ws.emit('message',log(SIG));
  assert.equal(c.status().connectionState,'ACTIVE');
  assert.equal(c.status().counters.observations,1);
  assert.equal(budget.status().problem,'DAILY_USAGE_LEDGER_WRITE_FAILURE');
  assert.equal(budget.canRpc(),false);
 }finally{await c?.stop();await rm(dir,{recursive:true,force:true});await rm(dir+'.tmp',{force:true})}
});
test('journal survives restart, records true loss and retries write failure',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-mi1-'));
 let fails=1;
 const write=async(path,contents)=>{
  if(fails-->0)throw Object.assign(Error('locked'),{code:'EBUSY'});
  return appendFile(path,contents);
 };
 const j=new MarketJournal({directory:dir,maxQueue:2,batchSize:2,
  write,flushMs:200000});
 try{
  j.append({type:'program_log',at:Date.UTC(2026,10,29),signature:SIG});
  j.append({type:'coverage_gap_open',at:Date.UTC(2026,10,29)+1000});
  assert.equal(j.append({type:'program_log',at:Date.UTC(2026,10,29)+2000}),false);
  await j.flush();
  assert.equal(j.status().failedWrites,1);
  assert.equal(j.status().pending,2);
  await j.flush();
  assert.equal(j.status().persisted,2);
  assert.equal(j.status().lost,1);
  await j.close();
  const text=await readFile(join(dir,'2026-11-29.ndjson'),'utf8');
  const rows=text.trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(x=>x.type!=='storage_loss').length,2);
  const files=await (await import('node:fs/promises')).readdir(dir);
  assert.ok(files.includes('2026-11-29.ndjson'));
  const receipts=[];
  for(const name of files.filter(x=>x.endsWith('.ndjson'))){
   const lines=(await readFile(join(dir,name),'utf8')).trim().split('\n');
   receipts.push(...lines.filter(Boolean).map(JSON.parse));
  }
  assert.equal(receipts.filter(x=>x.type==='storage_loss')
   .reduce((a,x)=>a+x.lostEvents,0),1);
  assert.equal(safeDay('2026-11-29'),true);
  assert.equal(safeDay('../../.env'),false);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('source-only hints and metadata never claim wallet ownership, directional trades or market price',()=>{
 assert.deepEqual(instructionHints([
  'Program log: Instruction: Buy','Program log: Instruction: Buy',
  'Program log: Instruction: CreateV2']),['Buy','CreateV2']);
 const summary=summarizeTransaction({slot:5,blockTime:null,transaction:{
  message:{accountKeys:[]}},meta:{err:null,preTokenBalances:[],
  postTokenBalances:[],innerInstructions:[]}});
 assert.equal(summary.blockTime,null);
 assert.deepEqual(summary.observedTokenMints,[]);
 assert.equal(summary.classification,'RPC_TRANSACTION_METADATA_ONLY');
 assert.equal(hashSignature(SIG),hashSignature(SIG));
});
