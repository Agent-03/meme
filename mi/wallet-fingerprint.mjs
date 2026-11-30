// MI.4C.1–9 — descriptive behavioral fingerprint from accepted native receipts.
// No strategy scores, bot labels, common-owner claims or lifetime statistics.
export const FINGERPRINT_VERSION='MI4C-FP-1';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const frac=(a,b)=>b>0?a/b:null;
const quant=(v,p)=>{if(!v.length)return null;const a=[...v].sort((x,y)=>x-y),i=(a.length-1)*p,l=Math.floor(i);return a[l]+(a[Math.ceil(i)]-a[l])*(i-l)};
const stats=v=>({samples:v.length,median:quant(v,.5),p25:quant(v,.25),p75:quant(v,.75),mean:v.length?v.reduce((a,b)=>a+b,0)/v.length:null});
const add=(m,k,n=1)=>m.set(k,(m.get(k)||0)+n);
const ordered=(a,b)=>a.slot-b.slot||a.chainAt-b.chainAt||a.receivedAt-b.receivedAt||a.eventKey.localeCompare(b.eventKey);
// Append-only accumulation; temporal/sequence summaries invalidate only
// touched groups. Full fingerprint uses the identical accumulator.
export function createFingerprintAccumulator(){
 const quoteGroups=new Map(),segments=new Map(),mintCounts=new Map(),buyMintUsd=new Map(),mintSides=new Map(),entryAges=[],buyUsd=[],sellUsd=[];
 const boughtMints=new Set(),soldMints=new Set(),frequencyCache=new Map(),sequenceCache=new Map();
 let entryUnknown=0,pricedBuys=0,pricedSells=0,buyCount=0,sellCount=0,rowCount=0;
 function append(rows){
 for(const r of rows){
  rowCount++;
  if(!segments.has(r.segment))segments.set(r.segment,[]);
  segments.get(r.segment).push(r);frequencyCache.delete(r.segment);add(mintCounts,r.mint);
  const group=JSON.stringify([r.segment,r.mint,r.quoteSymbol]);
  if(!mintSides.has(group))mintSides.set(group,[]);
  mintSides.get(group).push(r);sequenceCache.delete(group);
  if(r.side==='buy'){
   buyCount++;boughtMints.add(r.mint);
   const q=r.quoteSymbol;
   if(!quoteGroups.has(q))quoteGroups.set(q,{counts:new Map(),decimals:r.quoteDecimals??null,n:0});
   const g=quoteGroups.get(q);add(g.counts,r.quoteRaw);g.n++;
   if(g.decimals!==(r.quoteDecimals??null))g.decimals=null;
   if(finite(r.grossUsd)){buyUsd.push(r.grossUsd);pricedBuys++;add(buyMintUsd,r.mint,r.grossUsd)}
   const launch=r.launchEvidence;
   if(launch?.source==='NATIVE_CREATE_EVENT'&&Number.isSafeInteger(launch.chainAt)&&Number.isSafeInteger(launch.receivedAt)&&Number.isSafeInteger(launch.slot)&&launch.chainAt<=r.chainAt&&launch.receivedAt<=r.receivedAt&&launch.slot<=r.slot){
    entryAges.push((r.chainAt-launch.chainAt)/1000);
   }else entryUnknown++;
  }else{sellCount++;soldMints.add(r.mint);if(finite(r.grossUsd)){sellUsd.push(r.grossUsd);pricedSells++}}
 }
 }
 function result(accounting){
 const sizes=[...quoteGroups].map(([quote,g])=>{
  const sorted=[...g.counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const [raw,n]=sorted[0];
  return {quote,decimals:g.decimals,buyObservations:g.n,distinctSizes:sorted.length,modalRaw:raw,
   modalQuoteAmount:Number.isInteger(g.decimals)?Number(raw)/10**g.decimals:null,modalCount:n,modalShare:n/g.n,
   fixedSizeEvidence:g.n>=5&&n/g.n>=.8,topSizes:sorted.slice(0,5).map(([raw,count])=>({raw,count}))};
 }).sort((a,b)=>b.buyObservations-a.buyObservations||a.quote.localeCompare(b.quote));
 const dominant=sizes[0]||null;
 let observedSpanMs=0,transactions=0,rateTransactions=0,zeroSpanSegments=0,intervals=[],zeroIntervals=0,activeSeconds=0;
 const segmentSummaries=[];
 for(const [segment,rs] of segments){
  let f=frequencyCache.get(segment);
  if(!f){
   const tx=new Map();
   for(const r of rs){const prev=tx.get(r.signature);if(prev===undefined||r.chainAt<prev)tx.set(r.signature,r.chainAt)}
   const times=[...tx.values()].sort((a,b)=>a-b),span=times.at(-1)-times[0],gaps=[];
   for(let i=1;i<times.length;i++)gaps.push((times[i]-times[i-1])/1000);
   f={span,n:times.length,active:new Set(times.map(t=>Math.floor(t/1000))).size,gaps,firstAt:times[0],lastAt:times.at(-1)};
   frequencyCache.set(segment,f);
  }
  observedSpanMs+=f.span;transactions+=f.n;if(f.span>0)rateTransactions+=f.n;else zeroSpanSegments++;activeSeconds+=f.active;
  for(const d of f.gaps){intervals.push(d);if(d===0)zeroIntervals++}
  segmentSummaries.push({segment,transactions:f.n,spanSeconds:f.span/1000,firstAt:f.firstAt,lastAt:f.lastAt});
 }
 let transitions=0,switches=0,roundTrips=0,ambiguousSequences=0;
 const motifs=new Map();
 for(const [group,rs] of mintSides){
  let g=sequenceCache.get(group);
  if(!g){
   const orderedRows=[...rs].sort(ordered);
   g={ambiguous:new Set(orderedRows.map(r=>r.slot)).size!==orderedRows.length,transitions:0,switches:0,roundTrips:0,motifs:new Map()};
   if(!g.ambiguous){
    for(let i=1;i<orderedRows.length;i++){
     const a=orderedRows[i-1].side,b=orderedRows[i].side;g.transitions++;
     if(a!==b)g.switches++;
     if(a==='buy'&&b==='sell')g.roundTrips++;
    }
    for(let i=2;i<orderedRows.length;i++)add(g.motifs,orderedRows.slice(i-2,i+1).map(r=>r.side==='buy'?'B':'S').join(''));
   }
   sequenceCache.set(group,g);
  }
  if(g.ambiguous){ambiguousSequences++;continue}
  transitions+=g.transitions;switches+=g.switches;roundTrips+=g.roundTrips;
  for(const [pattern,n] of g.motifs)add(motifs,pattern,n);
 }
 const totalBuy=buyUsd.reduce((a,b)=>a+b,0),totalSell=sellUsd.reduce((a,b)=>a+b,0);
 const fullBuy=buyCount>0&&pricedBuys===buyCount,fullSell=sellCount>0&&pricedSells===sellCount;
 const holding=stats(accounting.matchedHoldingSeconds||[]);
 const motifList=[...motifs].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([pattern,count])=>({pattern,count}));
 const counts=[...mintCounts.values()];
 return {version:FINGERPRINT_VERSION,coverageComplete:false,ownershipInferred:false,observations:rowCount,
  fixedSizing:{byQuote:sizes,dominantQuote:dominant?.quote??null,dominantModalShare:dominant?.modalShare??null,buyUsd:stats(buyUsd)},
  frequency:{distinctTransactions:transactions,observedSpanSeconds:observedSpanMs/1000,activeSeconds,segments:segments.size,
   rateTransactions,zeroSpanSegments,transactionsPerMinute:observedSpanMs>=1000?rateTransactions/(observedSpanMs/60000):null,
   intervalSeconds:stats(intervals),sameSecondIntervals:zeroIntervals,segmentSummaries:segmentSummaries.slice(0,20)},
  holding:{...holding,under60Seconds:(accounting.matchedHoldingSeconds||[]).filter(x=>x<60).length,
   under300Seconds:(accounting.matchedHoldingSeconds||[]).filter(x=>x<300).length,unmatchedSells:accounting.unmatchedSells,invalidTimes:accounting.invalidHoldingTimes??0,
   method:'QUANTITY_WEIGHTED_FIFO_AGE_PER_MATCHED_SALE'},
  diversification:{distinctMints:mintCounts.size,distinctBoughtMints:boughtMints.size,distinctSoldMints:soldMints.size,
   largestMintTradeShare:frac(counts.reduce((a,n)=>Math.max(a,n),0),rowCount),tradeCountHhi:rowCount?counts.reduce((a,n)=>a+(n/rowCount)**2,0):null,
   buyCapitalHhi:fullBuy&&totalBuy>0?[...buyMintUsd.values()].reduce((a,n)=>a+(n/totalBuy)**2,0):null},
  entryTiming:{...stats(entryAges),unknownBuys:entryUnknown,buyObservations:buyCount,
   within30Seconds:entryAges.filter(x=>x<=30).length,within60Seconds:entryAges.filter(x=>x<=60).length,within300Seconds:entryAges.filter(x=>x<=300).length,
   method:'CAUSALLY_KNOWN_NATIVE_CREATE_EVENT_ONLY'},
  patterns:{buyShare:frac(buyCount,rowCount),sideTransitions:transitions,sideSwitchShare:frac(switches,transitions),buyToSellTransitions:roundTrips,
   ambiguousSequences,threeTradeMotifs:motifList},
  profitability:{grossPnlUsd:accounting.observedGrossPnlUsd,grossReturn:accounting.observedGrossReturn,winRate:accounting.observedWinRate,
   pricedMatchedSells:accounting.pricedMatchedSells,unmatchedSells:accounting.unmatchedSells,classification:accounting.classification,netProfitVerified:false},
  capital:{pricedBuyUsd:pricedBuys?totalBuy:null,pricedSellUsd:pricedSells?totalSell:null,pricedBuys,pricedSells,
   sellToBuyGrossRatio:fullBuy&&fullSell?frac(totalSell,totalBuy):null,
   grossBuyUsdPerObservedMinute:fullBuy&&observedSpanMs>=1000&&zeroSpanSegments===0?totalBuy/(observedSpanMs/60000):null,
   matchedBasisShareOfBuyUsd:fullBuy&&finite(accounting.observedMatchedCostUsd)?frac(accounting.observedMatchedCostUsd,totalBuy):null,
   note:'Observed deployment/turnover proxies; not actual starting capital, wallet balance or capital recycled.'},
  note:'Partial accepted receipts. Rates use first-to-last transaction span within positive-span segments, not wall-clock monitoring time. Fixed sizes and repeated patterns are descriptive, not proof of automation.'};
 }
 return {append,result};
}
export function fingerprint(rows,accounting){const state=createFingerprintAccumulator();state.append(rows);return state.result(accounting)}
export function compareFingerprints(a,b){
 if(a.observations<10||b.observations<10)return null;
 const parts=[];
 const bounded=(name,x,y)=>{if(finite(x)&&finite(y))parts.push({name,similarity:1-Math.min(1,Math.abs(x-y)),a:x,b:y})};
 const scaled=(name,x,y)=>{if(finite(x)&&finite(y)&&x>=0&&y>=0)parts.push({name,similarity:Math.exp(-Math.abs(Math.log1p(x)-Math.log1p(y))),a:x,b:y})};
 bounded('buy_share',a.patterns.buyShare,b.patterns.buyShare);
 bounded('mint_trade_hhi',a.diversification.tradeCountHhi,b.diversification.tradeCountHhi);
 if(a.fixedSizing.byQuote[0]?.buyObservations>=5&&b.fixedSizing.byQuote[0]?.buyObservations>=5&&a.fixedSizing.dominantQuote===b.fixedSizing.dominantQuote){
  bounded('fixed_size_share',a.fixedSizing.dominantModalShare,b.fixedSizing.dominantModalShare);
  const x=a.fixedSizing.byQuote[0],y=b.fixedSizing.byQuote[0];
  if(x.decimals===y.decimals&&Number.isInteger(x.decimals)){const max=Math.max(x.modalQuoteAmount,y.modalQuoteAmount);if(max>0)parts.push({name:'modal_quote_amount',similarity:Math.min(x.modalQuoteAmount,y.modalQuoteAmount)/max,a:x.modalQuoteAmount,b:y.modalQuoteAmount})}
 }
 if(a.frequency.distinctTransactions>=5&&b.frequency.distinctTransactions>=5)scaled('transaction_rate',a.frequency.transactionsPerMinute,b.frequency.transactionsPerMinute);
 if(a.holding.samples>=3&&b.holding.samples>=3)scaled('holding_median',a.holding.median,b.holding.median);
 if(a.patterns.sideTransitions>=5&&b.patterns.sideTransitions>=5)bounded('side_switch_share',a.patterns.sideSwitchShare,b.patterns.sideSwitchShare);
 if(a.entryTiming.samples>=5&&b.entryTiming.samples>=5)scaled('entry_age_median',a.entryTiming.median,b.entryTiming.median);
 if(parts.length<4)return null;
 return {similarity:parts.reduce((n,p)=>n+p.similarity,0)/parts.length,dimensions:parts.length,components:parts,
  method:'UNTRAINED_EQUAL_WEIGHT_DESCRIPTIVE_DISTANCE',ownershipInferred:false,coordinationVerified:false};
}
