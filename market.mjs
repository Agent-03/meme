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
 const sum=arr=>arr.reduce((acc,t)=>acc+(t.sol??0),0);
 const buySol=sum(buys),sellSol=sum(sells),amountCount=sample.filter(t=>t.sol!==null).length;
 const wallets=new Set(buys.map(t=>t.wallet).filter(Boolean));
 const bCaps=sample.map(t=>t.capSol).filter(v=>v!==null);
 const first=bCaps.length?bCaps[0]:null,last=bCaps.length?bCaps[bCaps.length-1]:null;
 return {buys:buys.length,sells:sells.length,count:sample.length,
   buySol:amountCount?buySol:null,sellSol:amountCount?sellSol:null,
   totalSol:amountCount?buySol+sellSol:null,
   buyers:wallets.size,
   buyShare:sample.length?buys.length/sample.length:null,
   solImbalance:amountCount&&buySol+sellSol>0?(buySol-sellSol)/(buySol+sellSol):null,
   tps:Math.round(sample.length/(windowMs/1000)*100)/100,
   capChangePct:first&&last!==null?((last-first)/first*100):null,
   observedFrom:sample.length?sample[0].at:null,
   lastEventAt:sample.length?sample[sample.length-1].at:null,
   availableVolumeMessages:amountCount,
   partial:amountCount<sample.length};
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
