// Trading-relevant Category 5 features. Exact raw arithmetic; no inferred wealth,
// wallet ownership, strategy edge or verified wallet-wide profit.
import assert from 'node:assert/strict';
export const VERSION='CATEGORY5-TRADING-INTELLIGENCE-1';
export const MAYHEM='BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s';
export const POLICY=Object.freeze({minMatched:30,minMints:10,minMatchFraction:.8,minBlockMatched:10,maxPositiveMintShare:.5,minConvergenceWallets:2});
const nat=x=>typeof x==='string'&&/^\d+$/.test(x);
const integer=x=>typeof x==='string'&&/^-?\d+$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const frac=(a,b)=>b>0?a/b:null;
const ratio=(a,b)=>b>0n?Number(a*1000000n/b)/1000000:null;
const sum=(rs,f)=>rs.reduce((n,r)=>n+f(r),0n);
const qtypes=['SOL','USDC'];
const count=(rs,f)=>rs.filter(f).length;
// Descriptive role evidence, not an identity or ownership classifier.
export function participantContext(p,strict=null){
 const labels=strict?.labels??[],act=strict?.activity,tx=act?.transactions??0;
 const role=p.wallet===MAYHEM?'DOCUMENTED_MAYHEM_VAULT':labels.includes('OBSERVED_INTERMEDIARY_ACTIVITY')?'OBSERVED_INTERMEDIARY_ACTIVITY':labels.includes('REPEATED_SIGNED_PAYER_ACTIVITY')?'REPEATED_SIGNED_PAYER_ACTIVITY':labels.includes('OBSERVED_MATCHED_INVENTORY_SALES')?'OBSERVED_MATCHED_INVENTORY_SALES':'UNRESOLVED_PARTICIPANT_ROLE';
 const fixed=p.behavior?.fixedSizing?.byQuote??[],frequency=p.behavior?.frequency;
 return {role,nativeLabels:labels,nativeSampleTransactions:tx||null,nativeSignedFraction:tx&&safe(act.signed)?act.signed/tx:null,nativeFeePayerFraction:tx&&safe(act.feePayer)?act.feePayer/tx:null,systematicSizingObserved:p.research?.systematic===true,fastTradingObserved:p.research?.fast===true,modalSizing:fixed.map(x=>({quote:x.quote,buyObservations:x.buyObservations,modalRaw:x.modalRaw,modalShare:x.modalShare})),observedTransactionsPerMinute:frequency?.transactionsPerMinute??null,automationVerified:false,ownershipVerified:false};
}
// Refresh compares observed population/flow monotonicity only. It is not
// a historical event-level prefix proof and must never be called one.
export function assertRefreshProgress(previous,current){
 assert(previous.wallet===current.wallet&&current.observations>=previous.observations,'wallet population regressed');
 for(const [quote,a] of Object.entries(previous.quotes)){
  const b=current.quotes[quote];assert(b,'previous quote disappeared');
  for(const k of ['buyEvents','sellEvents'])assert(safe(a[k])&&safe(b[k])&&b[k]>=a[k],'observed event counts regressed');
  for(const k of ['buyTurnoverRaw','sellTurnoverRaw'])assert(nat(a[k])&&nat(b[k])&&BigInt(b[k])>=BigInt(a[k]),'observed quote flow regressed');
 }
}
export function walletQuality(p,strict=null){
 assert(typeof p.wallet==='string'&&safe(p.observations)&&p.observations>0&&p.rawFlows&&p.rawLedger?.byQuote&&Array.isArray(p.outcomes),'invalid wallet profile');
 const roles=strict?.labels??[],excluded=p.wallet===MAYHEM?'DOCUMENTED_MAYHEM_VAULT':roles.includes('OBSERVED_INTERMEDIARY_ACTIVITY')?'OBSERVED_INTERMEDIARY_EXCLUDED':null;
 const quotes={};
 for(const quote of qtypes){
  const f=p.rawFlows[quote],l=p.rawLedger.byQuote[quote];if(!f){assert(!l||l.matched===0);continue}
  assert([f.buyQuote,f.sellQuote].every(nat)&&safe(f.buyCount)&&safe(f.sellCount),'invalid observed flow');
  const rows=p.outcomes.filter(o=>o.quote===quote),seen=new Set(),mints=new Map();
  for(const o of rows){
   assert(typeof o.mint==='string'&&safe(o.slot)&&typeof o.eventKey==='string'&&!seen.has(o.eventKey)&&nat(o.costRaw)&&nat(o.proceedsRaw)&&integer(o.pnlRaw)&&BigInt(o.proceedsRaw)-BigInt(o.costRaw)===BigInt(o.pnlRaw),'invalid matched outcome');
   seen.add(o.eventKey);mints.set(o.mint,(mints.get(o.mint)??0n)+BigInt(o.pnlRaw));
  }
  const cost=sum(rows,o=>BigInt(o.costRaw)),proceeds=sum(rows,o=>BigInt(o.proceedsRaw)),pnl=proceeds-cost;
  assert(rows.length<=f.sellCount&&rows.length===(l?.matched??0)&&cost===BigInt(l?.cost??'0')&&proceeds===BigInt(l?.proceeds??'0'),'profile outcome aggregate mismatch');
  const positive=[...mints.values()].filter(x=>x>0n),positiveTotal=positive.reduce((n,v)=>n+v,0n),largest=positive.reduce((n,v)=>v>n?v:n,0n),share=ratio(largest,positiveTotal);
  const sorted=rows.slice().sort((a,b)=>a.slot-b.slot||a.eventKey.localeCompare(b.eventKey)),split=sorted[Math.floor(sorted.length/2)]?.slot,early=sorted.filter(o=>o.slot<split),late=sorted.filter(o=>o.slot>=split);
  const earlyPnl=sum(early,o=>BigInt(o.pnlRaw)),latePnl=sum(late,o=>BigInt(o.pnlRaw)),match=frac(rows.length,f.sellCount);
  const gates={sample:rows.length>=POLICY.minMatched,diversity:mints.size>=POLICY.minMints,matchCoverage:match!==null&&match>=POLICY.minMatchFraction,positiveReturn:cost>0n&&pnl>0n,chronologicalConsistency:early.length>=POLICY.minBlockMatched&&late.length>=POLICY.minBlockMatched&&earlyPnl>0n&&latePnl>0n,concentration:share!==null&&share<=POLICY.maxPositiveMintShare};
  const eligible=!excluded&&Object.values(gates).every(Boolean);
  const modal=p.behavior?.fixedSizing?.byQuote?.find(x=>x.quote===quote);
  quotes[quote]={buyEvents:f.buyCount,sellEvents:f.sellCount,buyTurnoverRaw:f.buyQuote,sellTurnoverRaw:f.sellQuote,meanBuyEventRaw:f.buyCount?(BigInt(f.buyQuote)/BigInt(f.buyCount)).toString():null,modalBuyEventRaw:modal?.modalRaw??null,modalShare:modal?.modalShare??null,matchedSales:rows.length,unmatchedOrAmbiguousSales:f.sellCount-rows.length,matchedFraction:match,matchedMints:mints.size,matchedCostRaw:cost.toString(),matchedProceedsRaw:proceeds.toString(),conditionalGrossPnlRaw:rows.length?pnl.toString():null,conditionalGrossReturn:ratio(pnl,cost),positiveSaleFraction:frac(count(rows,o=>BigInt(o.pnlRaw)>0n),rows.length),positiveMints:positive.length,largestPositiveMintShare:share,earlyMatched:early.length,lateMatched:late.length,earlyPnlRaw:earlyPnl.toString(),latePnlRaw:latePnl.toString(),gates,tier:excluded?'EXCLUDED_ROLE':eligible?'OBSERVED_POSITIVE_CANDIDATE':rows.length?'OBSERVED_NOT_QUALIFIED':'NO_MATCHED_HISTORY'};
 }
 return {wallet:p.wallet,observations:p.observations,excludedRole:excluded,quotes,participantContext:participantContext(p,strict),behavior:{medianHoldingSeconds:p.behavior?.holding?.median??null,medianEntryAgeSeconds:p.behavior?.entryTiming?.median??null,systematicSizingObserved:p.research?.systematic===true,distinctMints:p.behavior?.diversification?.distinctMints??null},nativeEvidence:strict?{scope:'SEPARATE_FIXED_HISTORICAL_WINDOW',labels:roles,strict:strict.strict,afterWindowFailedFeesLamports:strict.strictAfterWindowFailedFeesLamports,activity:strict.activity}:null,capitalBalanceVerified:false,netProfitVerified:false,skillVerified:false};
}
export function observeWindow(rows,profiles,{lower,upper}){
 assert(safe(lower)&&safe(upper)&&lower<=upper,'invalid window');
 const groups=new Map(),ids=new Set();let buys=0n,sells=0n;const rawFlows={};
 for(const r of rows){
  assert(safe(r.slot)&&r.slot>=lower&&r.slot<=upper&&typeof r.eventKey==='string'&&!ids.has(r.eventKey)&&typeof r.wallet==='string'&&typeof r.mint==='string'&&typeof r.signature==='string'&&qtypes.includes(r.quoteSymbol)&&['buy','sell'].includes(r.side)&&nat(r.baseRaw)&&nat(r.quoteRaw)&&BigInt(r.baseRaw)>0n&&BigInt(r.quoteRaw)>0n,'invalid window row');
  ids.add(r.eventKey);const k=JSON.stringify([r.mint,r.quoteSymbol]),g=groups.get(k)??{mint:r.mint,quote:r.quoteSymbol,wallets:new Map(),buys:0n,sells:0n,buyBase:0n,sellBase:0n,events:0,signatures:new Set()};
  groups.set(k,g);const x=g.wallets.get(r.wallet)??{wallet:r.wallet,buy:0n,sell:0n,buyBase:0n,sellBase:0n,buyEvents:0,sellEvents:0,maxBuy:0n,signatures:new Set(),firstSlot:r.slot,lastSlot:r.slot};
  g.wallets.set(r.wallet,x);g.events++;g.signatures.add(r.signature);x.signatures.add(r.signature);x.firstSlot=Math.min(x.firstSlot,r.slot);x.lastSlot=Math.max(x.lastSlot,r.slot);
  const q=BigInt(r.quoteRaw),b=BigInt(r.baseRaw),fk=r.quoteSymbol+':'+r.side,flow=rawFlows[fk]??={events:0,base:0n,quote:0n};flow.events++;flow.base+=b;flow.quote+=q;
  if(r.side==='buy'){g.buys+=q;g.buyBase+=b;x.buy+=q;x.buyBase+=b;x.buyEvents++;if(q>x.maxBuy)x.maxBuy=q}else{g.sells+=q;g.sellBase+=b;x.sell+=q;x.sellBase+=b;x.sellEvents++}
 }
 const tokens=[];
 for(const g of groups.values()){
  const members=[...g.wallets.values()].map(x=>{
   const p=profiles.get(x.wallet),q=p?.quotes[g.quote],role=x.wallet===MAYHEM?'DOCUMENTED_MAYHEM_VAULT':p?.excludedRole??null,net=x.buy-x.sell,base=x.buyBase-x.sellBase;
   return {wallet:x.wallet,role,quality:role?'EXCLUDED_ROLE':q?.tier??'UNKNOWN_HISTORY',buyRaw:x.buy.toString(),sellRaw:x.sell.toString(),netQuoteBuyRaw:net.toString(),netBaseRaw:base.toString(),buyEvents:x.buyEvents,sellEvents:x.sellEvents,distinctTransactions:x.signatures.size,firstSlot:x.firstSlot,lastSlot:x.lastSlot,maxBuyEventRaw:x.maxBuy.toString(),maxBuyVsPriorMean: q?.meanBuyEventRaw?ratio(x.maxBuy,BigInt(q.meanBuyEventRaw)):null,buyShareOfObservedTokenFlow:ratio(x.buy,g.buys),accumulating:net>0n&&base>0n,distributing:net<0n&&base<0n,signatures:[...x.signatures]};
  });
  const c=members.filter(x=>x.quality==='OBSERVED_POSITIVE_CANDIDATE'&&x.accumulating),d=members.filter(x=>x.quality==='OBSERVED_POSITIVE_CANDIDATE'&&x.distributing),sigOwners=new Map();
  for(const x of c)for(const sig of x.signatures){const a=sigOwners.get(sig)??new Set();a.add(x.wallet);sigOwners.set(sig,a)}
  const shared=new Set([...sigOwners.values()].filter(a=>a.size>1).flatMap(a=>[...a])),unshared=c.filter(x=>!shared.has(x.wallet));
  const compact=x=>{const {signatures,...r}=x;return r};
  tokens.push({mint:g.mint,quote:g.quote,events:g.events,distinctTransactions:g.signatures.size,observedAddresses:members.length,buyRaw:g.buys.toString(),sellRaw:g.sells.toString(),netQuoteBuyRaw:(g.buys-g.sells).toString(),netBaseRaw:(g.buyBase-g.sellBase).toString(),candidateAccumulatingAddresses:c.length,candidateDistributingAddresses:d.length,candidateNetAccumulationRaw:sum(c,x=>BigInt(x.netQuoteBuyRaw)).toString(),candidateNetDistributionRaw:sum(d,x=>BigInt(x.netQuoteBuyRaw)).toString(),candidateBuyShare:ratio(sum(c,x=>BigInt(x.buyRaw)),g.buys),sharedTransactionCandidateAddresses:shared.size,distinctTransactionCandidateAddresses:unshared.length,convergenceCandidate:unshared.length>=POLICY.minConvergenceWallets,independentOwnershipVerified:false,priceImpactVerified:false,members:members.map(compact)});
 }
 return {slotWindow:{lower,upper},events:ids.size,tokens,rawFlows:Object.fromEntries(Object.entries(rawFlows).map(([k,v])=>[k,{events:v.events,base:v.base.toString(),quote:v.quote.toString()}])),netProfitVerified:false,statisticalEdgeVerified:false,executionReady:false};
}
