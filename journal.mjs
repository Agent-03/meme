// Durable append-only observation journal. Never store API credentials or raw WebSocket envelopes.
// One NDJSON file per UTC receive date. Writes are serialized; failed batches are retried.
import {mkdir,appendFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {classifyQuoteContext} from './quote-context.mjs';

const VALID_MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const finite=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const bounded=(x,n)=>typeof x==='string'?x.slice(0,n):null;
const maxQueue=100000;
export const JOURNAL_VERSION=1;
export function extractChainOrder(e){
 const slot=finite(e?.slot)??finite(e?.blockSlot)??null;
 const txIndex=finite(e?.txIndex)??finite(e?.transactionIndex)??null;
 const ixIndex=finite(e?.instructionIndex)??finite(e?.ixIndex)??null;
 return {
  slot:slot!==null&&Number.isSafeInteger(slot)&&slot>=0?slot:null,
  txIndex:txIndex!==null&&Number.isSafeInteger(txIndex)&&txIndex>=0?txIndex:null,
  ixIndex:ixIndex!==null&&Number.isSafeInteger(ixIndex)&&ixIndex>=0?ixIndex:null,
  blockTime:finite(e?.blockTime)??null
 };
}
// Allowlisted market/curve fields needed for later on-chain reconciliation. No auth payloads.
export function marketContext(e){
 return {
  bondingCurveKey:bounded(e?.bondingCurveKey,80),
  canonicalPool:bounded(e?.canonicalPool,80),
  baseMint:bounded(e?.baseMint,80),
  quoteTokenDecimals:finite(e?.quoteTokenDecimals),
  quoteContextResolved:e?.quoteContextResolved===false?false:
   e?.quoteContextResolved===true?true:null,
  quoteContextDeclaration:classifyQuoteContext(e).declaration,
  quoteLookupDisabled:e?.quoteLookupDisabled===true,
  isCanonicalPool:e?.isCanonicalPool===true,
  vTokensInBondingCurve:finite(e?.vTokensInBondingCurve),
  vQuoteInBondingCurve:finite(e?.vQuoteInBondingCurve),
  vSolInBondingCurve:finite(e?.vSolInBondingCurve),
  poolBaseReservesUi:finite(e?.poolBaseReservesUi),
  poolQuoteReservesUi:finite(e?.poolQuoteReservesUi),
  poolEffectiveQuoteReservesUi:finite(e?.poolEffectiveQuoteReservesUi),
  virtualQuoteReserves:finite(e?.virtualQuoteReserves),
  feePayer:bounded(e?.feePayer||e?.txSigner,80)
 };
}
export function launchRecord(e,at=Date.now(),solUsd=null){
 return {
  type:'launch',at, mint:bounded(e.mint,80),name:bounded(e.name,120),
  symbol:bounded(e.symbol,60),creator:bounded(e.traderPublicKey||e.creator,80),
  signature:bounded(e.signature,128),quoteMint:bounded(e.quoteMint,80),
  uri:bounded(e.uri,600),initialSolBuy:finite(e.solAmount),
  initialTokenBuy:finite(e.tokenAmount),
  capSol:e.quoteContextResolved===false||
   (e.quoteMint&&e.quoteMint!=='So11111111111111111111111111111111111111112')?
   null:finite(e.marketCapSol)??finite(e.marketCapQuote),
  capQuote:finite(e.marketCapQuote),
  solUsd:finite(solUsd),marketContext:marketContext(e),...extractChainOrder(e)
 };
}
export function tradeRecord(e,normalized,mint,at,solUsd){
 const quote=classifyQuoteContext(e,normalized);
 return {
  type:'trade',at,mint,side:normalized.side,wallet:bounded(normalized.wallet,80),
  signature:bounded(normalized.signature,128),
  sol:finite(normalized.sol),tokenAmount:finite(normalized.tokenAmount),
  capSol:finite(normalized.capSol),solUsd:finite(solUsd),
  quoteMint:bounded(e.quoteMint,80),quoteAmount:finite(e.quoteAmount),
  quoteContextResolved:quote.quoteContextResolved,
  quoteContextStatus:quote.status,
  quoteContextProvenance:quote.provenance,
  quoteContextDeclaration:quote.declaration,
  source:bounded(e.source,40),pool:bounded(e.pool||e.canonicalPool,80),
  marketContext:marketContext(e),...extractChainOrder(e)
 };
}
// A reported EBUSY may occur before or after an append reaches the file.
// Replay deduplicates by runId:seq; an interrupted write remains "at least once".
const LOCK_CODES=new Set(['EBUSY','EPERM','EACCES','EMFILE','ENFILE']);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export class EventJournal{
 constructor({directory='.data/journal',flushMs=125,flushSize=250,
  maximumQueue=maxQueue,clock=Date.now,appendFileFn=appendFile,mkdirFn=mkdir,
  sleepFn=pause,retryLimit=4,retryBaseMs=35}={}){
  this.directory=directory;this.flushMs=flushMs;this.flushSize=flushSize;
  this.maximumQueue=maximumQueue;this.clock=clock;
  this.appendFileFn=appendFileFn;this.mkdirFn=mkdirFn;this.sleepFn=sleepFn;
  this.retryLimit=Math.max(0,Math.min(10,Math.floor(retryLimit)));
  this.retryBaseMs=Math.max(1,retryBaseMs);
  this.queue=[];this.inflightCount=0;this.timer=null;this.pending=null;this.closed=false;
  this.runId=randomUUID();this.sequence=0;this.written=0;this.failed=0;this.dropped=0;
  this.retryAttempts=0;this.recoveredWrites=0;this.lastFailureAt=null;
  this.lastError=null;this.lastWrittenAt=null;
 }
 append(payload){
  if(this.closed)throw Error('Journal is closed');
  if(!payload||typeof payload.type!=='string')throw Error('Event type required');
  if(this.queue.length+this.inflightCount>=this.maximumQueue){
   this.dropped++;
   this.lastError='Journal queue full: observation not recorded; replay coverage is incomplete';
   return false;
  }
  const at=finite(payload.at)??this.clock();
  const event={schema:JOURNAL_VERSION,runId:this.runId,seq:++this.sequence,...payload,at};
  this.queue.push(JSON.stringify(event)+'\n');
  if(this.queue.length>=this.flushSize)void this.flush();
  else this.arm();
  return true;
 }
 arm(){
  if(this.closed||this.timer||this.pending)return;
  this.timer=setTimeout(()=>{this.timer=null;void this.flush()},this.flushMs);
  this.timer.unref?.();
 }
 async writeWithRetry(day,content){
  for(let attempt=0;;attempt++){
   try{
    await this.appendFileFn(join(this.directory,day+'.ndjson'),content,{encoding:'utf8'});
    if(attempt>0)this.recoveredWrites++;
    return;
   }catch(error){
    this.failed++;this.lastFailureAt=this.clock();
    this.lastError='Journal disk write failed: '+String(error?.message||error).slice(0,180);
    if(!LOCK_CODES.has(error?.code)||attempt>=this.retryLimit)throw error;
    this.retryAttempts++;
    await this.sleepFn(Math.min(1000,this.retryBaseMs*(2**attempt)));
   }
  }
 }
 async flush(){
  if(this.timer){clearTimeout(this.timer);this.timer=null}
  if(this.pending)return this.pending;
  if(!this.queue.length)return true;
  const batch=this.queue.splice(0,this.flushSize);
  this.inflightCount=batch.length;
  const job=(async()=>{
   let offset=0;
   try{
    await this.mkdirFn(this.directory,{recursive:true});
    // Confirm one UTC date at a time. A successfully written prefix never
    // goes back into the retry queue if a later date fails.
    while(offset<batch.length){
     const event=JSON.parse(batch[offset]);
     const day=new Date(event.at).toISOString().slice(0,10);
     let end=offset+1;
     while(end<batch.length&&new Date(JSON.parse(batch[end]).at)
      .toISOString().slice(0,10)===day)end++;
     await this.writeWithRetry(day,batch.slice(offset,end).join(''));
     this.written+=end-offset;
     this.lastWrittenAt=this.clock();
     offset=end;
    }
    this.lastError=null;
    return true;
   }catch(error){
    if(!this.lastError)
     this.lastError='Journal disk write failed: '+String(error?.message||error).slice(0,180);
    // Do not replay already-confirmed date segments.
    // An uncertain failing segment may contain partial bytes; replay dedups.
    this.queue.unshift(...batch.slice(offset));
    return false;
   }finally{
    this.inflightCount=0;
    this.pending=null;
    if(this.queue.length&&!this.closed)this.arm();
   }
  })();
  this.pending=job;
  return job;
 }
 status(){
  const buffered=this.queue.length+this.inflightCount;
  const hasKnownGaps=this.dropped>0;
  const healthy=!hasKnownGaps&&!this.lastError;
  const fullyFlushed=healthy&&buffered===0&&!this.pending;
  return {enabled:true,storage:this.directory,runId:this.runId,
   queued:this.queue.length,inflight:this.inflightCount,buffered,
   healthy,fullyFlushed,hasKnownGaps,written:this.written,
   writeFailures:this.failed,retryAttempts:this.retryAttempts,
   recoveredWrites:this.recoveredWrites,lastFailureAt:this.lastFailureAt,
   dropped:this.dropped,lastError:this.lastError,lastWrittenAt:this.lastWrittenAt,
   complete:healthy, // compatibility only: means no known gaps, NOT fully flushed
   note:'healthy means no known gaps/errors; fullyFlushed separately requires zero queued and inflight records. A clean queue is not durable against a filesystem power loss; retries may duplicate records and replay deduplicates.'};
 }
 async close(){
  if(this.timer){clearTimeout(this.timer);this.timer=null}
  this.closed=true;
  if(this.pending)await this.pending;
  while(this.queue.length){
   const n=this.queue.length;
   if(!await this.flush()||this.queue.length>=n)break;
  }
  return this.status();
 }
}
export function isValidMint(mint){return typeof mint==='string'&&VALID_MINT.test(mint)}
