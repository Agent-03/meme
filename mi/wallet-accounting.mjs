// MI.4B/C: conditional observed FIFO, never verified wallet inventory.
// Raw token units and quote amounts stay exact. USD uses rounded integer micros.
// Missing opening balances, transfers, other venues, fees and chain ordering
// prevent lifetime/net profitability claims.
const zero=0n;
const micros=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.round(n*1e6))?BigInt(Math.round(n*1e6)):null;
const dollar=n=>n===null?null:Number(n)/1e6;
const ratio=(a,b)=>b>zero?Number(a)/Number(b):null;
function split(amount,part,total){return amount===null?null:amount*part/total}
export function accountObservedTrades(rows,{marks={}}={}){
 const groups=new Map(),activity={buys:0,sells:0,priced:0,grossUsd:0,distinctMints:new Set()};
 for(const r of rows){
  activity[r.side==='buy'?'buys':'sells']++;activity.distinctMints.add(r.mint);
  if(r.grossUsd!==null){activity.priced++;activity.grossUsd+=r.grossUsd}
  const k=JSON.stringify([r.segment,r.mint,r.quoteSymbol]);
  if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);
 }
 let matchedSells=0,unmatchedSells=0,unpricedMatches=0,ambiguousGroups=0,wins=0,losses=0,flat=0;
 let cost=zero,proceeds=zero,positive=zero,negative=zero,openMark=zero,openCost=zero,markedGroups=0;
 const positions=[],matchedHoldingSeconds=[],matchedOutcomes=[];
 let invalidHoldingTimes=0;
 for(const trades of groups.values()){
  trades.sort((a,b)=>a.slot-b.slot||a.chainAt-b.chainAt||a.receivedAt-b.receivedAt||a.eventKey.localeCompare(b.eventKey));
  const first=trades[0],slots=new Set();
  // Without canonical transaction and event order, even two same-side lots
  // can change FIFO allocation or win counts. Exclude the entire group.
  const ambiguous=trades.some(r=>{if(slots.has(r.slot))return true;slots.add(r.slot);return false});
  if(ambiguous){ambiguousGroups++;positions.push({mint:first.mint,segment:first.segment,quoteSymbol:first.quoteSymbol,status:'AMBIGUOUS_SLOT_ORDER',observations:trades.length});continue}
  const lots=[];let head=0,inventory=zero,unknownDisposed=zero,matchedRaw=zero,groupCost=zero,groupProceeds=zero,groupMatches=0;
  for(const r of trades){
   const qty=BigInt(r.baseRaw),usd=micros(r.grossUsd);
   if(r.side==='buy'){lots.push({qty,usd,chainAt:r.chainAt});inventory+=qty;continue}
   // An oversell proves the observed ledger is not the wallet's inventory.
   // Do not cherry-pick a priced portion of an unmatched disposal.
   if(qty>inventory){
    unknownDisposed+=qty;unmatchedSells++;
    lots.length=0;head=0;inventory=zero;continue;
   }
   let remain=qty,basis=zero,known=true,weightedMs=0n,validTime=true;
   while(remain>zero){
    const lot=lots[head],take=remain<lot.qty?remain:lot.qty;
    const elapsed=r.chainAt-lot.chainAt;
    if(!Number.isSafeInteger(elapsed)||elapsed<0)validTime=false;else weightedMs+=take*BigInt(elapsed);
    const allocation=split(lot.usd,take,lot.qty);
    if(allocation===null)known=false;else{basis+=allocation;lot.usd-=allocation}
    lot.qty-=take;remain-=take;inventory-=take;if(lot.qty===zero)head++;
   }
   matchedRaw+=qty;matchedSells++;
   if(validTime)matchedHoldingSeconds.push(Number(weightedMs/qty)/1000);else invalidHoldingTimes++;
   if(!known||usd===null){unpricedMatches++;continue}
   const pnl=usd-basis;matchedOutcomes.push({mint:r.mint,slot:r.slot,eventKey:r.eventKey,pnlUsd:dollar(pnl)});cost+=basis;proceeds+=usd;groupCost+=basis;groupProceeds+=usd;groupMatches++;
   if(pnl>zero){wins++;positive+=pnl}else if(pnl<zero){losses++;negative-=pnl}else flat++;
  }
  const remaining=lots.slice(head);
  const basis=remaining.every(l=>l.usd!==null)?remaining.reduce((n,l)=>n+l.usd,zero):null;
  const mark=marks[first.mint];
  // Marks are only supplied for the currently connected segment and fresh
  // native price. Old-session open quantities are never called holdings.
  let markUsd=null,unrealized=null;
  if(inventory>zero&&basis!==null&&mark?.segment===first.segment&&Number.isFinite(mark.priceUsd)&&mark.priceUsd>0){
   markUsd=micros(Number(inventory)/1e6*mark.priceUsd);
   if(markUsd!==null){unrealized=markUsd-basis;openMark+=markUsd;openCost+=basis;markedGroups++}
  }
  positions.push({mint:first.mint,segment:first.segment,quoteSymbol:first.quoteSymbol,status:'OBSERVED_ONLY',
   observations:trades.length,remainingObservedRaw:inventory.toString(),unmatchedDisposalRaw:unknownDisposed.toString(),
   matchedRaw:matchedRaw.toString(),matchedGrossPnlUsd:groupMatches?dollar(groupProceeds-groupCost):null,
   observedOpenBasisUsd:dollar(basis),observedMarkUsd:dollar(markUsd),observedUnrealizedGrossUsd:dollar(unrealized)});
 }
 const samples=wins+losses+flat,estimate=samples?dollar(proceeds-cost):null;
 const classification=samples<20?'INSUFFICIENT_MATCHED_SAMPLE':estimate>0?'POSITIVE_OBSERVED_GROSS':estimate<0?'NEGATIVE_OBSERVED_GROSS':'FLAT_OBSERVED_GROSS';
 return {coverageComplete:false,netProfitVerified:false,inventoryVerified:false,classification,
  activity:{...activity,grossUsd:activity.priced?activity.grossUsd:null,distinctMints:activity.distinctMints.size},
  matchedSells,unmatchedSells,unpricedMatches,ambiguousGroups,pricedMatchedSells:samples,
  matchedHoldingSeconds,matchedOutcomes,invalidHoldingTimes,
  wins,losses,flat,observedWinRate:ratio(BigInt(wins),BigInt(samples)),
  observedGrossProfitFactor:ratio(positive,negative),profitFactorStatus:negative>zero?'CALCULATED':positive>zero?'NO_OBSERVED_LOSSES':'INSUFFICIENT_SAMPLE',observedGrossReturn:ratio(proceeds-cost,cost),
  observedMatchedCostUsd:samples?dollar(cost):null,observedMatchedProceedsUsd:samples?dollar(proceeds):null,
  observedGrossPnlUsd:estimate,observedUnrealizedGrossUsd:markedGroups?dollar(openMark-openCost):null,
  markedGroups,positions,
  note:'Conditional FIFO of observed trades only; excludes fees, transfers, unknown starting inventory, unobserved venues and ambiguous slot groups. Not verified net or lifetime P&L.'};
}
