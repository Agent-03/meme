// Durable append-only observation journal. Never store API credentials or raw WebSocket envelopes.
// One NDJSON file per UTC receive date. Writes are serialized; failed batches are retried.
import {mkdir,appendFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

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
  quoteLookupDisabled:e?.quoteLookupDisabled===true,
  isCanonicalPool:e?.isCanonicalPool===true,
  vTokensInBondingCurve:finite(e?.vTokensInBondingCurve),
  vQuoteInBondingCurve:finite(e?.vQuoteInBondingCurve),
  vSolInBondingCurve:finite(e?.vSolInBondingCurve),
  poolBaseReservesUi:finite(e?.poolBaseReservesUi),
  poolQuoteReservesUi:finite(e?.poolQuoteReservesUi),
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
 return {
  type:'trade',at,mint,side:normalized.side,wallet:bounded(normalized.wallet,80),
  signature:bounded(normalized.signature,128),
  sol:finite(normalized.sol),tokenAmount:finite(normalized.tokenAmount),
  capSol:finite(normalized.capSol),solUsd:finite(solUsd),
  quoteMint:bounded(e.quoteMint,80),quoteAmount:finite(e.quoteAmount),
  source:bounded(e.source,40),pool:bounded(e.pool||e.canonicalPool,80),
  marketContext:marketContext(e),...extractChainOrder(e)
 };
}
export class EventJournal{
 constructor({directory='.data/journal',flushMs=125,flushSize=250,maximumQueue=maxQueue,clock=Date.now}={}){
  this.directory=directory;this.flushMs=flushMs;this.flushSize=flushSize;this.maximumQueue=maximumQueue;this.clock=clock;
  this.queue=[];this.timer=null;this.pending=null;this.closed=false;
  this.runId=randomUUID();this.sequence=0;this.written=0;this.failed=0;this.dropped=0;
  this.lastError=null;this.lastWrittenAt=null;
 }
 append(payload){
  if(this.closed)throw Error('Journal is closed');
  if(!payload||typeof payload.type!=='string')throw Error('Event type required');
  if(this.queue.length>=this.maximumQueue){
   this.dropped++;
   this.lastError='Journal queue full: observation not recorded; replay coverage is incomplete';
   return false;
  }
  const at=finite(payload.at)??this.clock();
  const event={schema:JOURNAL_VERSION,runId:this.runId,seq:++this.sequence,
   ...payload,at};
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
 async flush(){
  if(this.timer){clearTimeout(this.timer);this.timer=null}
  if(this.pending)return this.pending;
  if(!this.queue.length)return true;
  const batch=this.queue.splice(0,this.flushSize);
  const job=(async()=>{
   try{
    await mkdir(this.directory,{recursive:true});
    // UTC-day rollover is split before writing. Array order is preserved.
    let day=null,buffer='',count=0;
    const persist=async()=>{if(count){
      await appendFile(join(this.directory,day+'.ndjson'),buffer,{encoding:'utf8'});
      this.written+=count;this.lastWrittenAt=this.clock();
      buffer='';count=0;
    }};
    for(const line of batch){
     const e=JSON.parse(line);
     const nextDay=new Date(e.at).toISOString().slice(0,10);
     if(day!==null&&day!==nextDay)await persist();
     day=nextDay;buffer+=line;count++;
    }
    await persist();
    this.lastError=null;return true;
   }catch(error){
    this.failed++;
    this.lastError='Journal disk write failed: '+String(error?.message||error).slice(0,180);
    // Partial files may have committed; retain only events not yet confirmed on disk.
    // Persist() clears flushed prefixes. Current implementation keeps full batch on
    // error, so replay readers deduplicate by runId:seq if partial writes occurred.
    this.queue.unshift(...batch);
    return false;
   }finally{
    this.pending=null;
    if(this.queue.length&&!this.closed)this.arm();
   }
  })();
  this.pending=job;
  return job;
 }
 status(){
  return {enabled:true,storage:this.directory,runId:this.runId,
   queued:this.queue.length,written:this.written,
   writeFailures:this.failed,dropped:this.dropped,
   lastError:this.lastError,lastWrittenAt:this.lastWrittenAt,
   complete:this.dropped===0&&this.failed===0&&!this.lastError};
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
