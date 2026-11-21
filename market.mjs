// High-frequency research rollups — all windows use locally observed messages, not exchange timestamps.
export const WINDOWS=[1000,3000,5000,15000,30000,60000,300000];
export const WINDOW_LABELS={'1000':'1s','3000':'3s','5000':'5s','15000':'15s','30000':'30s','60000':'1m','300000':'5m'};
const n=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
const nonnegative=v=>{const a=n(v);return a!==null&&a>=0?a:null};
const SOL='So11111111111111111111111111111111111111112';
export function normalizeMarketCap(event){
 if(!event||event.quoteContextResolved===false)return null;
 if(event.quoteMint&&event.quoteMint!==SOL)return null;
 // PumpDev marketCapSol is the SOL-denominated fully diluted market cap.
 return nonnegative(event.marketCapQuote)??nonnegative(event.marketCapSol);
}
export function normalizeTrade(event,receivedAt=Date.now()){
 if(!['buy','sell'].includes(event?.txType))return null;
 const quoteIsSol=!event.quoteMint||event.quoteMint===SOL;
 return {
  at:receivedAt,side:event.txType,
  wallet:typeof event.traderPublicKey==='string'?event.traderPublicKey:'',
  sol:quoteIsSol?(nonnegative(event.solAmount)??nonnegative(event.quoteAmount)):null,
  capSol:normalizeMarketCap(event),
  tokenAmount:nonnegative(event.tokenAmount),
  signature:typeof event.signature==='string'?event.signature:''
 };
}
export function appendTrade(existing,event,now=Date.now(),max=5000){
 existing.push(event);
 const min=now-300000;
 while(existing.length&&(existing[0].at<min||existing.length>max))existing.shift();
 return existing;
}
export function rollup(trades,windowMs,now=Date.now()){
 const sample=trades.filter(t=>t.at>=now-windowMs&&t.at<=now);
 const buys=sample.filter(t=>t.side==='buy'),sells=sample.filter(t=>t.side==='sell');
 const known=arr=>arr.filter(t=>nonnegative(t.sol)!==null);
 const knownBuys=known(buys),knownSells=known(sells);
 const missingBuys=buys.length-knownBuys.length,missingSells=sells.length-knownSells.length;
 // A single missing sell amount makes sell-side SOL volume UNKNOWN, not zero.
 const buySol=missingBuys?null:knownBuys.reduce((a,t)=>a+t.sol,0);
 const sellSol=missingSells?null:knownSells.reduce((a,t)=>a+t.sol,0);
 const complete=!missingBuys&&!missingSells;
 const totalSol=complete?buySol+sellSol:null;
 const amountCount=knownBuys.length+knownSells.length;
 const wallets=new Set(buys.map(t=>t.wallet).filter(Boolean));
 const bCaps=sample.map(t=>t.capSol).filter(v=>n(v)!==null);
 const first=bCaps.length?bCaps[0]:null,last=bCaps.length?bCaps[bCaps.length-1]:null;
 return {buys:buys.length,sells:sells.length,count:sample.length,
   buySol,sellSol,totalSol,
   buyers:wallets.size,
   buyShare:sample.length?buys.length/sample.length:null,
   solImbalance:complete&&totalSol>0?(buySol-sellSol)/totalSol:null,
   tps:Math.round(sample.length/(windowMs/1000)*100)/100,
   capChangePct:first&&last!==null?((last-first)/first*100):null,
   observedFrom:sample.length?sample[0].at:null,
   lastEventAt:sample.length?sample[sample.length-1].at:null,
   availableVolumeMessages:amountCount,missingBuyVolumeMessages:missingBuys,
   missingSellVolumeMessages:missingSells,volumeComplete:complete,
   partial:!complete};
}
export function marketActivity(trades,now=Date.now()){
 const windows={};
 for(const ms of WINDOWS)windows[WINDOW_LABELS[ms]]=rollup(trades,ms,now);
 const capTicks=trades.filter(t=>t.capSol!==null&&t.at>=now-300000);
 const chart=[];
 for(const t of capTicks){
  const last=chart[chart.length-1];
  if(last&&t.at-last.at<1000)chart[chart.length-1]={at:t.at,capSol:t.capSol};
  else chart.push({at:t.at,capSol:t.capSol});
 }
 const last=trades[trades.length-1]||null;
 return {windows,chart:chart.slice(-300),lastTradeAt:last?.at??null,observations:trades.length};
}


// Bounded best-effort provider retransmission guard. An on-chain transaction
// signature alone is NOT unique per token event: multiple transfers/trades may
// occur within one transaction. Match the observed side, trader, exact values,
// cap and optional instruction identifiers as well. Missing signatures stay
// unfiltered rather than guessing that two trades were duplicates.
const fingerprintValue=x=>Number.isFinite(x)?String(x):'unknown';
export function tradeIdentity(mint,trade,event={}){
 if(typeof mint!=='string'||typeof trade?.signature!=='string'||!trade.signature)return null;
 if(typeof trade.wallet!=='string'||!trade.wallet)return null;
 const slot=Number.isSafeInteger(event.slot)?event.slot:
  Number.isSafeInteger(event.blockSlot)?event.blockSlot:null;
 const instruction=Number.isSafeInteger(event.instructionIndex)?event.instructionIndex:
  Number.isSafeInteger(event.ixIndex)?event.ixIndex:null;
 const tradeIndex=Number.isSafeInteger(event.tradeIndex)?event.tradeIndex:
  Number.isSafeInteger(event.eventIndex)?event.eventIndex:null;
 return [mint,trade.signature,trade.side,trade.wallet,
  fingerprintValue(trade.sol),fingerprintValue(trade.tokenAmount),
  fingerprintValue(trade.capSol),fingerprintValue(slot),
  fingerprintValue(instruction),fingerprintValue(tradeIndex)].join('|');
}
export class TradeDeduplicator{
 constructor({maxEntries=25000,ttlMs=300000}={}){
  this.maxEntries=Math.max(1,Math.floor(maxEntries));
  this.ttlMs=Math.max(1000,ttlMs);
  this.seen=new Map();
  this.duplicates=0;
 }
 isDuplicate(mint,trade,event={},now=Date.now()){
  const id=tradeIdentity(mint,trade,event);
  if(!id)return false;
  // Avoid unbounded memory use under intense launch traffic.
  for(const [key,expires] of this.seen){
   if(expires>now)break;
   this.seen.delete(key);
  }
  const existing=this.seen.get(id);
  if(existing!==undefined&&existing>now){this.duplicates++;return true}
  if(existing!==undefined)this.seen.delete(id);
  this.seen.set(id,now+this.ttlMs);
  while(this.seen.size>this.maxEntries)
   this.seen.delete(this.seen.keys().next().value);
  return false;
 }
 status(){return {duplicatesSkipped:this.duplicates,retainedIdentities:this.seen.size,
  caveat:'Signature + event fingerprints; ambiguous same-transaction events may not be uniquely distinguishable'} }
}
