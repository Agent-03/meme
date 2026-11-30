// MI.1 Helius Pump.fun/PumpSwap market collector.
// Standard Solana logsSubscribe works on Helius Free. It is NOT a decoded
// trade feed and does NOT guarantee full-market completeness or executable prices.
// No signing, wallets, trades, paper positions or strategy imports.
export const PROGRAMS=Object.freeze({
 pumpfun:'6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
 pumpswap:'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'
});
const SOL='So11111111111111111111111111111111111111112';
const signatureOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
const pubkeyOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const bounded=(value,limit=140)=>typeof value==='string'?value.slice(0,limit):'';
const clamp=(value,min,max,fallback)=>Number.isFinite(Number(value))?
 Math.max(min,Math.min(max,Math.floor(Number(value)))):fallback;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function hashSignature(s){
 let h=2166136261;for(let i=0;i<s.length;i++){
  h=Math.imul(h^s.charCodeAt(i),16777619);
 }return h>>>0;
}
export function instructionHints(logs){
 const out=[];
 for(const line of logs||[]){
  const m=typeof line==='string'&&line.match(/^Program log: Instruction: ([A-Za-z0-9_]{2,64})/);
  if(m&&out.length<12&&!out.includes(m[1]))out.push(m[1]);
 }
 return out;
}
export function summarizeTransaction(transaction){
 const message=transaction?.transaction?.message;
 const keys=(message?.accountKeys||[]).map(x=>
  typeof x==='string'?x:x?.pubkey).filter(pubkeyOK);
 const signers=(message?.accountKeys||[]).filter(x=>
  x&&typeof x==='object'&&x.signer===true).map(x=>x.pubkey).filter(pubkeyOK);
 const allBalances=[
  ...(transaction?.meta?.preTokenBalances||[]),
  ...(transaction?.meta?.postTokenBalances||[])
 ];
 const mints=[...new Set(allBalances.map(x=>x.mint)
  .filter(x=>pubkeyOK(x)&&x!==SOL))].slice(0,100);
 return {
  signature:transaction?.transaction?.signatures?.[0]||null,
  slot:finite(transaction?.slot)?transaction.slot:null,
  blockTime:finite(transaction?.blockTime)?transaction.blockTime:null,
  success:transaction?.meta?.err===null,
  feeLamports:finite(transaction?.meta?.fee)?transaction.meta.fee:null,
  signers:signers.slice(0,30),observedTokenMints:mints,
  accountKeys:keys.length,innerInstructionGroups:
   (transaction?.meta?.innerInstructions||[]).length,
  classification:'RPC_TRANSACTION_METADATA_ONLY',
  caveat:'Mint association does not prove a buy, sell, launch or price; no wallet ownership inferred.'
 };
}
const makeCounters=()=>({sourceMessages:0,observations:0,
 uniqueSignatures:0,duplicateProgramReceipts:0,
 transactionDetails:0,transactionsUnavailable:0,rpcRequests:0,
 rpcErrors:0,rpcSkippedBudget:0,rpcSkippedSampling:0,
 rpcSkippedQueue:0,rpcRetries:0,sourceByteCount:0,
 wsReconnects:0,connectionGaps:0,sourceErrors:0,
 programInvocations:0,successfulInvocations:0,failedInvocations:0,
 mentionOnly:0,rpcEvicted:0});
export class HeliusCollector{
 constructor({apiKey='',journal,wsFactory=url=>new WebSocket(url),
  fetchFn=fetch,now=()=>Date.now(),config={},
  budget=null,onTransaction=null,programStreamEnabled=true,
  onProgramLogs=null,onFullTransaction=null,onConnection=null,oracleAccounts={},onOracle=null,fullStream=false}={}){
  if(!journal||typeof journal.append!=='function')throw Error('Journal required');
  this.apiKey=apiKey;this.journal=journal;this.wsFactory=wsFactory;
  this.fetchFn=fetchFn;this.now=now;this.budget=budget;
  this.onTransaction=typeof onTransaction==='function'?onTransaction:null;
  this.programStreamEnabled=programStreamEnabled;
  this.onProgramLogs=onProgramLogs;this.onFullTransaction=onFullTransaction;this.onConnection=onConnection;
  this.oracleAccounts=Object.entries(oracleAccounts);this.onOracle=onOracle;this.fullStream=fullStream;
  this.expectedSubscriptions=(fullStream?1:2)+this.oracleAccounts.length;this.oracleBootstrapBusy=false;
  this.config={
   sampleEvery:clamp(config.sampleEvery,1,100000,512),
   createSampleEvery:clamp(config.createSampleEvery,1,100000,16),
   maxTaskAgeMs:clamp(config.maxTaskAgeMs,5000,120000,45000),
   rpcPerMinute:clamp(config.rpcPerMinute,0,600,5),
   rpcDailyCap:clamp(config.rpcDailyCap,0,10000000,400),
   rpcQueueCap:clamp(config.rpcQueueCap,5,500,30),
   maxFrameBytes:clamp(config.maxFrameBytes,4096,4194304,1048576),
   wssSessionMbCap:clamp(config.wssSessionMbCap,16,10000,512),
   recentLimit:clamp(config.recentLimit,20,300,100)
  };
  this.started=false;this.stopped=false;this.ws=null;this.connected=false;
  this.connectionState=apiKey?'NOT_STARTED':'MISSING_HELIUS_API_KEY';
  this.lastEventAt=null;this.lastMessageAt=null;this.lastConnectAt=null;
  this.lastDisconnectAt=null;this.connectedSince=null;this.gapSince=null;
  this.lastIssue=null;this.reconnectAttempt=0;this.reconnectTimer=null;
  this.bandwidthPaused=false;
  this.handshakeTimer=null;this.subscribeTimer=null;
  this.watchdogTimer=null;this.rpcTimer=null;this.rpcDraining=false;
  this.reqIndex=100;this.pendingSubscribe=new Map();
  this.subscriptions=new Map();this.programCounts={pumpfun:0,pumpswap:0};
  this.lastSlot={pumpfun:null,pumpswap:null};
  this.counters=makeCounters();this.recent=[];
  this.minuteCounts=new Map();
  this.seenProgram=new Map();this.seenSignatures=new Map();
  this.enrichmentSeen=new Set();this.rpcQueue=[];
  this.currentDay=new Date(this.now()).toISOString().slice(0,10);
  this.rpcToday=0;this.lastRpcAt=0;
 }
 record(event,{visible=true}={}){
  this.journal.append(event);
  if(visible){
   this.recent.unshift({
    type:event.type,at:event.at,program:event.program||null,
    signature:event.signature||null,slot:event.slot??null,
    instructionHints:event.instructionHints||[],
    outcome:event.outcome||null,
    observedTokenMints:event.observedTokenMints||[],
    issue:event.issue||null,
    note:event.note||null
   });
   if(this.recent.length>this.config.recentLimit)
    this.recent.length=this.config.recentLimit;
  }
 }
 start(){
  if(this.started)return;this.started=true;
  if(this.programStreamEnabled&&this.budget&&!this.budget.canConnect()){
   this.bandwidthPaused=true;this.connectionState='BANDWIDTH_BUDGET_PAUSED';
   this.lastIssue='HELIUS_DAILY_BANDWIDTH_CAP_REACHED';
   this.record({type:'coverage_budget_pause',at:this.now(),
    source:'HELIUS',reason:this.lastIssue,coverageComplete:false});
   return;
  }
  if(!this.apiKey){
   this.connectionState='MISSING_HELIUS_API_KEY';
   this.record({type:'source_not_configured',at:this.now(),source:'HELIUS',
    note:'Set HELIUS_API_KEY in .env; no historical feed is implied.'});
   return;
  }
  if(this.programStreamEnabled)this.connect();
  else this.connectionState='RPC_VERIFICATION_ONLY';
  this.rpcTimer=setInterval(()=>{void this.tickRpc()},Math.max(100,Math.min(1000,Math.floor(60000/Math.max(1,this.config.rpcPerMinute)))));
  this.rpcTimer.unref?.();
  this.watchdogTimer=setInterval(()=>{
   if(this.connected&&this.now()-(this.lastMessageAt||0)>90000){
    this.lastIssue='WEBSOCKET_ACTIVITY_TIMEOUT';
    try{this.ws?.close()}catch{}
   }
  },10000);
  this.watchdogTimer.unref?.();
 }
 connect(){
  if(this.stopped)return;
  this.connectionState='CONNECTING';this.pendingSubscribe.clear();
  this.subscriptions.clear();
  // The secret URL is used only inside the backend and NEVER logged or sent to clients.
  const endpoint='wss://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey);
  let socket;
  try{socket=this.wsFactory(endpoint)}
  catch{this.connectionState='CONNECTION_ERROR';this.scheduleReconnect();return}
  this.ws=socket;
  const startAt=this.now();
  this.handshakeTimer=setTimeout(()=>{
   if(!this.connected&&this.ws===socket){this.lastIssue='WEBSOCKET_HANDSHAKE_TIMEOUT';
    try{socket.close()}catch{};this.scheduleReconnect()}
  },16000);
  this.handshakeTimer.unref?.();
  socket.addEventListener('open',()=>{
   if(this.ws!==socket||this.stopped)return;
   clearTimeout(this.handshakeTimer);
   this.connected=true;this.connectedSince=this.now();
   this.lastConnectAt=this.now();this.lastMessageAt=this.now();
   this.connectionState='SUBSCRIBING';
   // Reset backoff ONLY after both program subscriptions are acknowledged.
   // Invalid credentials or provider subscription denials must not hammer RPC.
   this.subscribeTimer=setTimeout(()=>{
    if(this.connectionState==='SUBSCRIBING'&&this.ws===socket){
     this.lastIssue='PROGRAM_SUBSCRIPTION_ACK_TIMEOUT';
     try{socket.close()}catch{}
    }
   },16000);
   this.subscribeTimer.unref?.();
   const requests=this.fullStream?[['native-full','transactionSubscribe',[
    {accountInclude:Object.values(PROGRAMS),vote:false,failed:false},
    {commitment:'confirmed',encoding:'jsonParsed',transactionDetails:'full',showRewards:false,maxSupportedTransactionVersion:1}
   ]]]:Object.entries(PROGRAMS).map(([program,address])=>[program,'logsSubscribe',
    [{mentions:[address]},{commitment:'confirmed'}]]);
   for(const [symbol,account] of this.oracleAccounts)requests.push(['native-oracle:'+symbol,'accountSubscribe',[account,{encoding:'base64',commitment:'confirmed'}]]);
   for(const [program,method,params] of requests){
    const id=++this.reqIndex;this.pendingSubscribe.set(id,program);
    try{socket.send(JSON.stringify({jsonrpc:'2.0',id,method,params}))}
    catch{this.lastIssue='SUBSCRIPTION_SEND_FAILURE';try{socket.close()}catch{};return}
   }
  });
  socket.addEventListener('message',event=>{
   if(this.ws!==socket||this.stopped)return;
   this.processMessage(event.data);
  });
  socket.addEventListener('error',()=>{
   if(this.ws!==socket||this.stopped)return;
   this.lastIssue='WEBSOCKET_TRANSPORT_ERROR';
   this.counters.sourceErrors++;
   try{socket.close()}catch{}
  });
  socket.addEventListener('close',()=>{
   if(this.ws!==socket||this.stopped)return;
   clearTimeout(this.handshakeTimer);
   clearTimeout(this.subscribeTimer);
   this.lastDisconnectAt=this.now();
   this.connected=false;this.onConnection?.(false);
   this.connectionState=this.bandwidthPaused?
    'BANDWIDTH_BUDGET_PAUSED':'DISCONNECTED';
   this.subscriptions.clear();this.pendingSubscribe.clear();
   if(this.gapSince===null){
    this.gapSince=this.now();this.counters.connectionGaps++;
    this.record({type:'coverage_gap_open',at:this.gapSince,source:'HELIUS',
     programs:Object.keys(PROGRAMS),reason:'WEBSOCKET_DISCONNECTED',
     coverageComplete:false});
   }
   if(!this.bandwidthPaused)this.scheduleReconnect();
  });
  this.record({type:'source_connection_attempt',at:startAt,
   source:'HELIUS',transport:this.fullStream?'RAW_FULL_TRANSACTION_SUBSCRIBE':'STANDARD_LOGS_SUBSCRIBE',commitment:'confirmed'},
   {visible:false});
 }
 processMessage(raw){
  const received=this.now();
  this.lastMessageAt=received;
  const size=Buffer.byteLength(typeof raw==='string'?raw:String(raw));
  this.counters.sourceByteCount+=size;this.counters.sourceMessages++;
  const dailyAllowed=!this.budget||this.budget.observeBytes(size);
  const receivedCap=this.config.wssSessionMbCap*1048576;
  if((this.counters.sourceByteCount>receivedCap||!dailyAllowed)&&!this.bandwidthPaused){
   this.bandwidthPaused=true;
   this.connectionState='BANDWIDTH_BUDGET_PAUSED';
   this.lastIssue=dailyAllowed?'WSS_SESSION_BYTE_CAP_REACHED':
    'HELIUS_DAILY_BANDWIDTH_CAP_REACHED';
   this.record({type:'coverage_budget_pause',source:'HELIUS',at:received,
    reason:this.lastIssue,bytes:this.counters.sourceByteCount,
    capBytes:dailyAllowed?receivedCap:this.budget?.status().receivedBytesCap,
    coverageComplete:false});
   this.gapSince=received;this.counters.connectionGaps++;
   try{this.ws?.close()}catch{}
   return;
  }
  if(this.bandwidthPaused)return;
  if(size>this.config.maxFrameBytes){
   this.counters.sourceErrors++;this.lastIssue='OVERSIZED_WS_FRAME_NOT_STORED';
   this.record({type:'coverage_gap',at:received,source:'HELIUS',
    reason:'OVERSIZED_WS_FRAME_NOT_STORED',bytes:size,coverageComplete:false});
   return;
  }
  let m;try{m=JSON.parse(typeof raw==='string'?raw:String(raw))}
  catch{this.counters.sourceErrors++;this.lastIssue='INVALID_JSON_FRAME';return}
  if(Number.isInteger(m?.id)&&this.pendingSubscribe.has(m.id)){
   const program=this.pendingSubscribe.get(m.id);
   this.pendingSubscribe.delete(m.id);
   if(m.error||!Number.isInteger(m.result)){
    this.counters.sourceErrors++;this.lastIssue='SUBSCRIPTION_REJECTED_'+program;
    this.record({type:'source_subscription_error',source:'HELIUS',at:received,
     program,code:m.error?.code??null,coverageComplete:false});
    try{this.ws?.close()}catch{}
    return;
   }
   this.subscriptions.set(m.result,program);
   this.record({type:'subscription_confirmed',source:'HELIUS',at:received,
    program,subscriptionId:m.result,coverageComplete:false},
    {visible:false});
   if(program.startsWith('native-oracle:'))void this.bootstrapOracle();
   if(this.subscriptions.size===this.expectedSubscriptions){
    this.connectionState='ACTIVE';this.onConnection?.(true);
    this.reconnectAttempt=0;
    clearTimeout(this.subscribeTimer);
    if(this.gapSince!==null){
     this.record({type:'coverage_gap_close',source:'HELIUS',at:received,
      startedAt:this.gapSince,durationMs:received-this.gapSince,
      note:'Reconnect does not backfill missed confirmed transactions.',
      coverageComplete:false});
     this.gapSince=null;
    }
   }
   return;
  }
  const subscription=this.subscriptions.get(m?.params?.subscription);
  if(m?.method==='accountNotification'&&subscription?.startsWith('native-oracle:')){
   try{this.onOracle?.(m.params.result?.value,subscription.slice(14))}catch{this.counters.oracleErrors=(this.counters.oracleErrors||0)+1}
   return;
  }
  if(m?.method==='transactionNotification'&&subscription==='native-full'){
   const r=m.params.result,tx=r?.transaction;
   if(!signatureOK(r?.signature)||!Number.isSafeInteger(r?.slot)||r.slot<0||tx?.meta?.err!==null)return;
   this.counters.observations++;this.lastEventAt=received;
   this.counters.nativeFullTransactions=(this.counters.nativeFullTransactions||0)+1;
   try{this.onFullTransaction?.(tx,{signature:r.signature,slot:r.slot,at:received})}
   catch{this.counters.tokenDecodeErrors=(this.counters.tokenDecodeErrors||0)+1}
   return;
  }
  if(m?.method!=='logsNotification')return;
  const program=this.subscriptions.get(m?.params?.subscription);
  if(!program)return;
  const value=m?.params?.result?.value;
  const signature=value?.signature,slot=m?.params?.result?.context?.slot;
  if(!signatureOK(signature)||!Number.isSafeInteger(slot)||slot<0){
   this.counters.sourceErrors++;
   this.record({type:'invalid_log_notification',at:received,source:'HELIUS',
    program,reason:'MISSING_VALID_SIGNATURE_OR_SLOT',coverageComplete:false});
   return;
  }
  const key=program+':'+signature;
  if(this.seenProgram.has(key)){
   this.counters.duplicateProgramReceipts++;return;
  }
  this.seenProgram.set(key,received);
  if(this.seenProgram.size>25000)
   this.seenProgram.delete(this.seenProgram.keys().next().value);
  if(!this.seenSignatures.has(signature)){
   this.counters.uniqueSignatures++;
   this.seenSignatures.set(signature,received);
   if(this.seenSignatures.size>25000)
    this.seenSignatures.delete(this.seenSignatures.keys().next().value);
  }
  const logs=Array.isArray(value.logs)?value.logs.filter(x=>typeof x==='string'):[];
  const hints=instructionHints(logs);
  const invoked=logs.some(line=>line.startsWith(
   'Program '+PROGRAMS[program]+' invoke ['));
  const successful=value.err===null;
  const createHint=invoked&&successful&&program==='pumpfun'&&
   hints.some(h=>/^Create(V2)?$/i.test(h));
  if(invoked){
   this.counters.programInvocations++;
   if(successful)this.counters.successfulInvocations++;
   else this.counters.failedInvocations++;
  }else this.counters.mentionOnly++;
  this.counters.observations++;this.programCounts[program]++;
  const minute=Math.floor(received/60000)*60000;
  this.minuteCounts.set(minute,(this.minuteCounts.get(minute)||0)+1);
  if(this.minuteCounts.size>120)
   this.minuteCounts.delete(this.minuteCounts.keys().next().value);
  this.lastSlot[program]=slot;this.lastEventAt=received;
  // Keep compact mention/failure counters; the native runtime journals only
  // successful invoked program observations. This reduces disk load, not network bytes.
  if(!this.onProgramLogs||invoked&&successful)this.record({
   type:'program_log',source:'HELIUS_STANDARD_WSS',at:received,
   program,programId:PROGRAMS[program],slot,signature,
   observedSuccess:successful,err:value.err??null,
   logs:invoked&&successful?logs:[],
   logRetention:invoked&&successful?'FULL':'COMPACT_MENTION_OR_FAILURE',
   instructionHints:hints,classification:!invoked?'PROGRAM_MENTION_ONLY':
    successful?'SUCCESSFUL_PROGRAM_INVOCATION':'FAILED_PROGRAM_INVOCATION',
   commitment:'confirmed',providerBlockTime:null,
   coverageComplete:!this.onProgramLogs&&this.connectionState==='ACTIVE'
  });
  if(invoked&&successful){
   // Both program subscriptions can deliver the same transaction. The native
   // callback decodes all program frames, so only dispatch once per signature.
   if(this.onProgramLogs){this.nativeLogSeen??=new Set();if(this.nativeLogSeen.has(signature))return;
    this.nativeLogSeen.add(signature);if(this.nativeLogSeen.size>50000)this.nativeLogSeen.delete(this.nativeLogSeen.values().next().value)}
   let decoded=false;
   if(this.onProgramLogs){
    try{decoded=this.onProgramLogs(logs,{signature,slot,at:received,program})===true}
    catch{this.counters.tokenDecodeErrors=(this.counters.tokenDecodeErrors||0)+1}
   }
   if(!decoded)this.scheduleEnrichment(signature,program,received,{createHint});
  }
 }
 canNativeRpc({allowLiveBusy=false}={}){
  if(this.stopped||!this.apiKey||!allowLiveBusy&&this.rpcDraining||this.config.rpcPerMinute===0||this.config.rpcDailyCap===0)return false;
  const day=new Date(this.now()).toISOString().slice(0,10);
  if(day!==this.currentDay){this.currentDay=day;this.rpcToday=0}
  return this.rpcToday<this.config.rpcDailyCap&&(!this.budget||this.budget.canRpc())&&
   this.now()-this.lastRpcAt>=60000/Math.max(1,this.config.rpcPerMinute);
 }
 canHistoryRpc(){return this.canNativeRpc({allowLiveBusy:true})}
 async nativeAccounts(addresses){
  if(!Array.isArray(addresses)||!addresses.length||addresses.length>100||!this.canNativeRpc())return null;
  if(this.budget&&!this.budget.recordRpc())return null;
  this.rpcDraining=true;this.lastRpcAt=this.now();this.rpcToday++;this.counters.rpcRequests++;
  try{
   const r=await this.fetchFn('https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),
    {method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(8000),
     body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getMultipleAccounts',params:[addresses,{encoding:'base64',commitment:'confirmed'}]})});
   if(r.status===429){this.lastRpcAt=this.now()+120000;throw Error('RPC_RATE_LIMIT')}
   if(!r.ok)throw Error('RPC_HTTP');
   const wire=await r.text();if(Buffer.byteLength(wire)>4000000)throw Error('RPC_SIZE');
   const result=JSON.parse(wire).result;
   if(!Array.isArray(result?.value)||result.value.length!==addresses.length||!Number.isSafeInteger(result.context?.slot))throw Error('RPC_SCHEMA');
   return result;
  }catch{this.counters.nativeAccountErrors=(this.counters.nativeAccountErrors||0)+1;return null}
  finally{this.rpcDraining=false}
 }
 async bootstrapOracle(){
  if(!this.oracleAccounts.length||this.oracleBootstrapBusy||this.stopped||!this.apiKey)return;
  if(this.config.rpcPerMinute===0||this.config.rpcDailyCap===0||this.rpcDraining)return;
  if(this.now()-this.lastRpcAt<60000/Math.max(1,this.config.rpcPerMinute))return;
  const day=new Date(this.now()).toISOString().slice(0,10);
  if(day!==this.currentDay){this.currentDay=day;this.rpcToday=0}
  if(this.rpcToday>=this.config.rpcDailyCap||this.budget&&!this.budget.recordRpc())return;
  this.oracleBootstrapBusy=true;this.rpcDraining=true;this.lastRpcAt=this.now();this.rpcToday++;
  this.counters.rpcRequests++;
  try{
   const r=await this.fetchFn('https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),
    {method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(8000),
     body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getMultipleAccounts',params:[this.oracleAccounts.map(x=>x[1]),{encoding:'base64',commitment:'confirmed'}]})});
   if(!r.ok)throw Error('ORACLE_HTTP');
   const wire=await r.text();if(Buffer.byteLength(wire)>16000)throw Error('ORACLE_SIZE');
   const data=JSON.parse(wire);if(!Array.isArray(data.result?.value)||data.result.value.length!==this.oracleAccounts.length)throw Error('ORACLE_MISSING');
   if(!this.stopped)for(let i=0;i<this.oracleAccounts.length;i++)this.onOracle?.(data.result.value[i],this.oracleAccounts[i][0]);
  }catch{this.counters.oracleErrors=(this.counters.oracleErrors||0)+1}
  finally{this.oracleBootstrapBusy=false;this.rpcDraining=false}
 }
 requestVerification({signature,program='pumpfun',at=this.now()}={}){
  if(!signatureOK(signature)||!Object.hasOwn(PROGRAMS,program))return false;
  return this.scheduleEnrichment(signature,program,at,
   {createHint:true,force:true});
 }
 scheduleEnrichment(signature,program,at,{createHint=false,force=false}={}){
  if(this.enrichmentSeen.has(signature))return false;
  this.enrichmentSeen.add(signature);
  if(this.enrichmentSeen.size>35000)
   this.enrichmentSeen.delete(this.enrichmentSeen.values().next().value);
  const stride=createHint?this.config.createSampleEvery:this.config.sampleEvery;
  if(!force&&hashSignature(signature)%stride!==0){
   this.counters.rpcSkippedSampling++;return;
  }
  if(this.config.rpcPerMinute===0||this.config.rpcDailyCap===0){
   this.counters.rpcSkippedBudget++;return;
  }
  const day=new Date(this.now()).toISOString().slice(0,10);
  if(day!==this.currentDay){this.currentDay=day;this.rpcToday=0}
  if(this.rpcToday+this.rpcQueue.length>=this.config.rpcDailyCap){
   this.counters.rpcSkippedBudget++;return;
  }
  const cutoff=this.now()-this.config.maxTaskAgeMs;
  this.rpcQueue=this.rpcQueue.filter(x=>x.at>=cutoff);
  if(this.rpcQueue.length>=this.config.rpcQueueCap){
   if(!createHint){this.counters.rpcSkippedQueue++;return}
   const index=this.rpcQueue.findIndex(x=>!x.createHint);
   if(index<0){this.counters.rpcSkippedQueue++;return}
   this.rpcQueue.splice(index,1);this.counters.rpcEvicted++;
  }
  this.rpcQueue.push({signature,program,at,tries:0,
   createHint,readyAt:this.now()+600});
  return true;
 }
 // Concurrent read-only historical RPC lane. Shares the same logical request
 // pacing and persistent budget as live RPC; HTTP batches are not free calls.
 async historyRpc(calls){
  if(!Array.isArray(calls)||!calls.length||calls.length>100||!calls.every(c=>['getTransaction','getBlock','getTransactionsForAddress','getSlot','getTokenAccountsByOwner','getSignaturesForAddress'].includes(c.method))||!this.canHistoryRpc())return {status:'DEFERRED',results:[]};
  const maxBatch=Math.max(1,Math.floor(this.config.rpcPerMinute/60));
  if(calls.length>maxBatch)return {status:'DEFERRED',results:[]};
  let n=0;for(;n<calls.length&&this.rpcToday<this.config.rpcDailyCap;n++){if(this.budget&&!this.budget.recordRpc())break;this.rpcToday++;this.counters.rpcRequests++}
  if(!n)return {status:'DEFERRED',results:[]};
  const started=this.now(),interval=60000/Math.max(1,this.config.rpcPerMinute);
  this.lastRpcAt=started+(n-1)*interval;
  const batch=calls.slice(0,n).map((c,i)=>({jsonrpc:'2.0',id:i+1,method:c.method,params:c.params}));
  this.historyInflight=(this.historyInflight||0)+1;this.counters.historyHttpRequests=(this.counters.historyHttpRequests||0)+1;
  let bytes=0,bodyMs=0,parseMs=0,headersMs=0;
  const result=(status,results=[],reason=null)=>({status,results,submitted:n,bytes,headersMs,bodyMs,parseMs,...(reason?{reason}:{})});
  try{
   const response=await this.fetchFn('https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(30000),body:JSON.stringify(batch.length===1?batch[0]:batch)});
   headersMs=Math.max(0,this.now()-started);
   if(response.status===429){this.lastRpcAt=Math.max(this.lastRpcAt,this.now()+120000);this.lastIssue='HELIUS_RPC_RATE_LIMIT';this.counters.historyRateLimits=(this.counters.historyRateLimits||0)+1;return result('RATE_LIMIT',[],'HTTP_429')}
   if(!response.ok)return result(response.status===401||response.status===403?'DENIED':batch.length>1&&[400,405,413,415,422].includes(response.status)?'BATCH_UNSUPPORTED':'HTTP_ERROR',[],'HTTP_'+String(response.status));
   const bodyStart=performance.now(),cap=64*1024*1024;
   let wire;
   // Bound actual decompressed bytes while reading, not after allocating a
   // huge string. Test transports without ReadableStream retain text fallback.
   if(response.body?.getReader){
    const reader=response.body.getReader(),chunks=[];
    try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>cap){void reader.cancel().catch(()=>{});return result('RESPONSE_TOO_LARGE',[],'BODY_LIMIT')}chunks.push(value)}}
    finally{reader.releaseLock()}
    wire=Buffer.concat(chunks,bytes).toString('utf8');
   }else{wire=await response.text();bytes=Buffer.byteLength(wire);if(bytes>cap)return result('RESPONSE_TOO_LARGE',[],'BODY_LIMIT')}
   bodyMs=performance.now()-bodyStart;
   const parseStart=performance.now();let data;
   try{data=this.performanceTimer?this.performanceTimer('history RPC JSON parse',()=>JSON.parse(wire)):JSON.parse(wire)}catch{return result('INVALID_JSON',[],'JSON_PARSE')}
   parseMs=performance.now()-parseStart;
   if(batch.length>1&&!Array.isArray(data))return result('BATCH_UNSUPPORTED',[],'NON_ARRAY_BATCH');
   const reply=Array.isArray(data)?data:[data],byId=new Map(),duplicates=new Set();
   for(const x of reply){if(!Number.isSafeInteger(x?.id)||x.id<1||x.id>n)continue;if(byId.has(x.id))duplicates.add(x.id);byId.set(x.id,x)}
   const results=batch.map(c=>{const x=byId.get(c.id);return !x||duplicates.has(c.id)?{status:'MISSING_RESPONSE'}:x.error?{status:'RPC_ERROR',code:Number.isInteger(x.error.code)?x.error.code:null}:Object.hasOwn(x,'result')?{status:'OK',result:x.result}:{status:'MISSING_RESPONSE'}});
   if(results.some(x=>x.status==='RPC_ERROR'&&[429,-32429].includes(x.code))){this.lastRpcAt=Math.max(this.lastRpcAt,this.now()+120000);this.lastIssue='HELIUS_RPC_RATE_LIMIT';this.counters.historyRateLimits=(this.counters.historyRateLimits||0)+1;return result('RATE_LIMIT',[],'RPC_RATE_LIMIT')}
   if(batch.length>1&&results.every(x=>x.status==='RPC_ERROR'&&[-32600,-32601,-32602].includes(x.code)))return result('BATCH_UNSUPPORTED',results,'RPC_BATCH_REJECTED');
   return result('OK',results);
  }catch(e){this.counters.rpcErrors++;const code=e?.cause?.code||e?.code;const reason=e?.name==='TimeoutError'||['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ETIMEDOUT'].includes(code)?'TIMEOUT':['ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','UND_ERR_SOCKET'].includes(code)?code:e?.name==='AbortError'?'ABORTED':'NETWORK_FAILURE';return result('TRANSPORT_ERROR',[],reason)}
  finally{this.historyInflight--;this.counters.historyLastLatencyMs=Math.max(0,this.now()-started)}
 }
 async nativeSignatures(address,before){
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)||before&&!signatureOK(before)||!this.canNativeRpc())return null;
  if(this.budget&&!this.budget.recordRpc())return null;
  this.rpcDraining=true;this.lastRpcAt=this.now();this.rpcToday++;this.counters.rpcRequests++;
  try{
   const options={commitment:'finalized',limit:1000,...(before?{before}:{})};
   const r=await this.fetchFn('https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(15000),body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getSignaturesForAddress',params:[address,options]})});
   if(r.status===429){this.lastRpcAt=this.now()+120000;this.lastIssue='HELIUS_RPC_RATE_LIMIT'}
   if(!r.ok)throw Error('HISTORY_HTTP');const wire=await r.text();if(Buffer.byteLength(wire)>2000000)throw Error('HISTORY_SIZE');
   const rows=JSON.parse(wire).result;
   if(!Array.isArray(rows)||rows.length>1000||rows.some((x,i)=>!signatureOK(x.signature)||!Number.isSafeInteger(x.slot)||x.slot<0||!Object.hasOwn(x,'err')||i&&x.slot>rows[i-1].slot)||new Set(rows.map(x=>x.signature)).size!==rows.length||before&&rows.some(x=>x.signature===before))throw Error('HISTORY_SCHEMA');
   return rows;
  }catch{this.counters.walletHistoryRpcErrors=(this.counters.walletHistoryRpcErrors||0)+1;return null}finally{this.rpcDraining=false}
 }
 async nativeTransaction(signature,commitment='confirmed'){
  if(!signatureOK(signature)||!this.canNativeRpc())return null;
  if(this.budget&&!this.budget.recordRpc())return null;
  this.lastRpcAt=this.now();this.rpcToday++;this.counters.rpcRequests++;this.rpcDraining=true;
  try{
   const r=await this.fetchFn('https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransaction',params:[signature,{encoding:'jsonParsed',commitment:commitment==='finalized'?'finalized':'confirmed',maxSupportedTransactionVersion:1}]})});
   if(r.status===429){this.lastRpcAt=this.now()+120000;this.lastIssue='HELIUS_RPC_RATE_LIMIT'}
   if(!r.ok)return null;
   const wire=await r.text();if(Buffer.byteLength(wire)>750000)return null;
   const tx=JSON.parse(wire).result;if(!tx||tx.transaction?.signatures?.[0]!==signature)return null;
   this.counters.transactionDetails++;
   this.record({type:'wallet_reconciliation_transaction',source:'HELIUS_JSON_RPC',at:this.now(),signature,slot:tx.slot,rawTransaction:tx,coverageComplete:false});
   return tx;
  }catch{this.counters.rpcErrors++;return null}finally{this.rpcDraining=false}
 }
 async tickRpc(){
  if(this.stopped)return;
  // Historical HTTP is independent of the live in-flight mutex. The global
  // start-time pacing and persistent RPC allowance are still shared.
  // Every fourth eligible dispatch while live is idle reserves a live turn.
  const fast=this.walletHistory?.fastRecovery;
  if(fast&&this.canHistoryRpc()){
   this.historyTurn=(this.historyTurn||0)+1;
   if((this.rpcDraining||this.historyTurn%4!==0)&&fast.dispatch(this))return;
  }
  if(this.rpcDraining)return;
  if(!fast&&this.walletHistory&&this.canNativeRpc()&&await this.walletHistory.tick(this))return;
  // Reconciliation shares the provider scheduler. Fairness, not a separate spending cap.
  if(this.walletResearch&&this.canNativeRpc()&&(!this.nativeRecovery?.pending.size&&!this.rpcQueue.length||this.now()-this.walletResearch.lastRpc>=2*60000/Math.max(1,this.config.rpcPerMinute))){
   if(await this.walletResearch.tickRpc(this))return;
  }
  // Alternate native account recovery with transaction enrichment on the
  // same rate limiter. Recovery cannot consume an independent quota.
  if(this.nativeRecovery?.pending.size&&this.canNativeRpc()&&(!this.rpcQueue.length||!this.lastRpcWasRecovery)){
   const beforeCalls=this.rpcToday;await this.nativeRecovery.tick();
   if(this.rpcToday!==beforeCalls){this.lastRpcWasRecovery=true;return}
  }
  if(!this.rpcQueue.length){this.walletHistory?.fastRecovery?.dispatch(this);return}
  const before=this.rpcQueue.length;
  this.rpcQueue=this.rpcQueue.filter(x=>x.at>=this.now()-this.config.maxTaskAgeMs);
  this.counters.rpcEvicted+=before-this.rpcQueue.length;
  if(!this.rpcQueue.length)return;
  const day=new Date(this.now()).toISOString().slice(0,10);
  if(day!==this.currentDay){this.currentDay=day;this.rpcToday=0}
  if(this.rpcToday>=this.config.rpcDailyCap||
   (this.budget&&!this.budget.canRpc())){
   this.counters.rpcSkippedBudget+=this.rpcQueue.length;
   this.rpcQueue.length=0;return;
  }
  const minInterval=60000/Math.max(1,this.config.rpcPerMinute);
  if(this.config.rpcPerMinute===0||this.now()-this.lastRpcAt<minInterval)return;
  const index=this.rpcQueue.findIndex(x=>x.createHint&&x.readyAt<=this.now());
  const readyIndex=index>=0?index:this.rpcQueue.findIndex(x=>x.readyAt<=this.now());
  if(readyIndex<0)return;
  const task=this.rpcQueue.splice(readyIndex,1)[0];
  if(this.budget&&!this.budget.recordRpc()){
   this.counters.rpcSkippedBudget++;return;
  }
  this.lastRpcAt=this.now();this.rpcToday++;this.counters.rpcRequests++;this.lastRpcWasRecovery=false;
  this.rpcDraining=true;
  try{
   const response=await this.fetchFn(
    'https://mainnet.helius-rpc.com/?api-key='+encodeURIComponent(this.apiKey),
    {method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransaction',
      params:[task.signature,{encoding:'jsonParsed',commitment:'confirmed',
       maxSupportedTransactionVersion:1}]}),
     signal:AbortSignal.timeout(10000)}
   );
   if(!response.ok){
    if(response.status===429){
     this.lastRpcAt=this.now()+120000;
     this.lastIssue='HELIUS_RPC_RATE_LIMIT';
    }else if(response.status===401||response.status===403){
     this.lastIssue='HELIUS_RPC_AUTHORIZATION_ERROR';
    }
    throw Error('RPC_HTTP_'+response.status);
   }
   // Do not accept unlimited response sizes even if a node returns malformed data.
   const wire=await response.text();
   if(Buffer.byteLength(wire)>750000)throw Error('RPC_TRANSACTION_TOO_LARGE');
   const data=JSON.parse(wire);
   if(data.error)throw Error('RPC_JSON_ERROR_'+String(data.error.code??'UNKNOWN'));
   if(!data.result)throw Error('RPC_TRANSACTION_NOT_YET_AVAILABLE');
   const summary=summarizeTransaction(data.result);
   this.counters.transactionDetails++;
   this.record({type:'transaction_detail',source:'HELIUS_JSON_RPC',at:this.now(),
    program:task.program,signature:task.signature,
    sampledBy:'DETERMINISTIC_SIGNATURE_HASH',
    samplingModulo:this.config.sampleEvery,slot:summary.slot,
    observedTokenMints:summary.observedTokenMints,
    blockTime:summary.blockTime,summary,
    rawTransaction:data.result,classification:'RECEIVED_RPC_TRANSACTION_NOT_TRADE_DECODING'});
   if(this.onFullTransaction){
    try{this.onFullTransaction(data.result,{signature:task.signature,slot:data.result.slot,at:this.now()})}
    catch{this.counters.tokenDecodeErrors=(this.counters.tokenDecodeErrors||0)+1}
   }
   if(this.onTransaction){
    try{this.onTransaction(data.result,{signature:task.signature,
     program:task.program,at:this.now(),priorityCreate:task.createHint})}
    catch{this.counters.tokenDecodeErrors=(this.counters.tokenDecodeErrors||0)+1}
   }
  }catch(error){
   const reason=bounded(String(error?.message||'RPC_UNAVAILABLE')
    .replaceAll(this.apiKey,'[REDACTED]')
    .replaceAll(encodeURIComponent(this.apiKey),'[REDACTED]'),80);
   // Retry only transient failures, with a strict bounded count and daily cap.
   if(task.tries<2&&reason!=='RPC_TRANSACTION_TOO_LARGE'&&
    !reason.startsWith('RPC_JSON_ERROR_')&&
    reason!=='RPC_HTTP_401'&&reason!=='RPC_HTTP_403'){
    task.tries++;
    task.readyAt=this.now()+(task.tries===1?4000:15000);
    this.rpcQueue.push(task);this.counters.rpcRetries++;
   }else{
    this.counters.rpcErrors++;
    if(reason==='RPC_TRANSACTION_NOT_YET_AVAILABLE')this.counters.transactionsUnavailable++;
    this.record({type:'rpc_enrichment_failure',at:this.now(),
     source:'HELIUS_JSON_RPC',program:task.program,signature:task.signature,
     issue:reason,attempts:task.tries+1,coverageComplete:false});
   }
  }finally{this.rpcDraining=false}
 }
 scheduleReconnect(){
  if(this.stopped||this.bandwidthPaused||this.reconnectTimer)return;
  this.counters.wsReconnects++;
  this.reconnectAttempt=Math.min(10,this.reconnectAttempt+1);
  const delay=Math.min(60000,1000*2**Math.min(6,this.reconnectAttempt-1));
  this.reconnectTimer=setTimeout(()=>{
   this.reconnectTimer=null;
   const stale=this.ws;
   this.ws=null; // Ignore late close events from a superseded socket.
   if(stale){try{stale.close()}catch{}}
   this.connected=false;this.connect();
  },delay);
  this.reconnectTimer.unref?.();
 }
 status(){
  return {
   source:'HELIUS',mode:'MARKET_INTELLIGENCE_ONLY',at:this.now(),
   configured:!!this.apiKey,connectionState:this.connectionState,
   programStreamEnabled:this.programStreamEnabled,
   connected:this.connected&&this.connectionState==='ACTIVE',
   subscriptions:[...this.subscriptions.values()].sort(),
   programs:Object.entries(PROGRAMS).map(([name,id])=>({
    name,programId:id,subscribed:[...this.subscriptions.values()].includes(name)||[...this.subscriptions.values()].includes('native-full'),
    observations:this.programCounts[name],lastSlot:this.lastSlot[name]
   })),
   started:this.started,lastEventAt:this.lastEventAt,
   lastMessageAt:this.lastMessageAt,lastConnectAt:this.lastConnectAt,
   lastDisconnectAt:this.lastDisconnectAt,gapOpenSince:this.gapSince,
   issue:this.lastIssue,counters:{...this.counters},
   quota:{plan:'UNSPECIFIED',actualCreditsRemaining:null,
    note:'Only local request/byte estimates. Helius billing and free-tier stream capacity must be checked in your Helius dashboard.',
    sampledTransactionStride:this.config.sampleEvery,
    rpcPerMinuteCap:this.config.rpcPerMinute,
    rpcDailyCap:this.config.rpcDailyCap,rpcCallsToday:this.rpcToday,
    rpcQueueDepth:this.rpcQueue.length,historyHttpInflight:this.historyInflight||0,
    dailyBudget:this.budget?.status()||null,
    wssReceivedBytesCapPerProcess:this.config.wssSessionMbCap*1048576,
    wssBudgetPaused:this.bandwidthPaused},
   journal:this.journal.status(),recent:this.recent.slice(0,70),
   activityMinutes:Array.from({length:15},(_,i)=>{
    const minute=(Math.floor(this.now()/60000)-14+i)*60000;
    return {minute,count:this.minuteCounts.get(minute)||0};
   }),
   noTrading:true,transactionsDecoded:false,
   coverageCaveat:this.onProgramLogs||this.onFullTransaction?'Native event decoder is attached; subscription acknowledgement is not proof of complete event coverage.':'Program logs omit parsed trade amounts, FDV and verified wallet roles. Data is live-only with documented gaps; no historical market completeness.'
  };
 }
 async stop(){
  this.stopped=true;clearInterval(this.rpcTimer);
  clearTimeout(this.handshakeTimer);clearTimeout(this.subscribeTimer);
  clearTimeout(this.reconnectTimer);clearInterval(this.watchdogTimer);
  try{this.ws?.close()}catch{}
  this.connected=false;this.onConnection?.(false);this.connectionState='STOPPED';
  this.budget?.close();
  await this.journal.close();
 }
}
