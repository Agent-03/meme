// Deterministic, research-only entry/exit signal intelligence.
// No buy/sell execution. Uses received trades only; distinct addresses != distinct owners.
import {rollup} from './market.mjs';

export const INTELLIGENCE_RULES=Object.freeze({
 runnerMinBuys5s:4,runnerMinBuyers5s:3,runnerMinBuySol5s:1.0,
 runnerMaxFdvUsd:25000,runnerMaxAgeMs:90000,runnerMinNetSol5s:0.30,
 runnerMaxBuyerShare:0.78,
 cautionMinSells5s:3,cautionMinSellSol5s:0.45,cautionSellFactor5s:1.35,
 exitMinSells5s:5,exitMinSellSol5s:1.0,exitSellFactor5s:2.0,
 exitDrawdownPct:0.25,exitDrawdownSellSol15s:0.5,
 staleAfterMs:8500,recoverHoldMs:4000,transitionHoldMs:1200
});
const num=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const safeSol=x=>num(x)!==null&&x>=0?x:null;
const capPercent=(a,b)=>b>0&&a!==null?(a-b)/b:null;
const asObject=x=>x&&typeof x==='object'?x:{};
const cleanFirst=(value)=>Number.isFinite(value)?value:null;
function recent(trades,now,ms){return trades.filter(t=>t.at>=now-ms&&t.at<=now)}
function buyConcentration(trades,now){
 const buys=recent(trades,now,5000).filter(t=>t.side==='buy'&&safeSol(t.sol)!==null&&t.wallet);
 const grouped=new Map();for(const b of buys)grouped.set(b.wallet,(grouped.get(b.wallet)||0)+b.sol);
 const total=[...grouped.values()].reduce((x,y)=>x+y,0);
 return total>0?Math.max(0,...grouped.values())/total:null;
}
function earlyWalletSells(trades,launchAt,now){
 const early=new Set(trades.filter(t=>t.side==='buy'&&t.wallet&&t.at<=launchAt+5000)
  .map(t=>t.wallet));
 const sellers=recent(trades,now,15000).filter(t=>t.side==='sell'&&early.has(t.wallet));
 return {observedEarlyWallets:early.size,sellingWallets:new Set(sellers.map(t=>t.wallet)).size,
  sellSol:sellers.reduce((x,t)=>x+(safeSol(t.sol)??0),0),
  ownerLinksVerified:false,coverage:'partial'};
}
// Designed to run every received trade and on the server's regular sync interval.
export function evaluateIntelligence(token,now=Date.now(),solUsd=null,rules=INTELLIGENCE_RULES){
 const trades=Array.isArray(token.trades)?token.trades:[];
 const w5=rollup(trades,5000,now),w15=rollup(trades,15000,now);
 const prev5=rollup(trades.filter(t=>t.at<now-5000),5000,now-5000);
 const last=trades.at(-1),age=last?Math.max(0,now-last.at):null;
 const pinned=Number.isFinite(token.entryPinnedAt)&&!token.entryDismissed;
 const cap=num(token.capSol),usd=num(solUsd);
 const fdv=cap!==null&&usd!==null&&usd>0?cap*usd:null;
 const peak=num(token.peakCapSol);
 const peakDrop=peak!==null&&peak>0&&cap!==null?Math.max(0,(peak-cap)/peak):null;
 const buyerShare=buyConcentration(trades,now);
 const buy5=safeSol(w5.buySol),sell5=safeSol(w5.sellSol);
 const buy15=safeSol(w15.buySol),sell15=safeSol(w15.sellSol);
 const prevBuy5=safeSol(prev5.buySol);
 const net5=buy5!==null&&sell5!==null?buy5-sell5:null;
 const acceleration=buy5!==null&&prevBuy5!==null&&prevBuy5>0?
  buy5/prevBuy5:null;
 const early=earlyWalletSells(trades,token.launched||now,now);
 const coverageOk=token.tracking===true&&age!==null&&age<=rules.staleAfterMs;
 const runner=coverageOk&&!pinned&&fdv!==null&&fdv<=rules.runnerMaxFdvUsd&&
  now-token.launched<=rules.runnerMaxAgeMs&&
  w5.buys>=rules.runnerMinBuys5s&&w5.buyers>=rules.runnerMinBuyers5s&&
  buy5!==null&&buy5>=rules.runnerMinBuySol5s&&net5!==null&&
  net5>=rules.runnerMinNetSol5s&&(buyerShare===null||buyerShare<=rules.runnerMaxBuyerShare);
 const sellDominance5=buy5!==null&&sell5!==null&&
  sell5>=rules.cautionMinSellSol5s&&sell5>=buy5*rules.cautionSellFactor5s;
 const weak=coverageOk&&pinned&&w5.sells>=rules.cautionMinSells5s&&sellDominance5;
 const exitFlow=coverageOk&&pinned&&w5.sells>=rules.exitMinSells5s&&sell5!==null&&
  buy5!==null&&sell5>=rules.exitMinSellSol5s&&sell5>=buy5*rules.exitSellFactor5s;
 const exitDrop=coverageOk&&pinned&&peakDrop!==null&&
  peakDrop>=rules.exitDrawdownPct&&w15.sells>=3&&sell15!==null&&buy15!==null&&
  sell15>=rules.exitDrawdownSellSol15s&&sell15>=buy15*1.2;
 let state='SCANNING',reason='Monitoring received trade flow; no entry or exit condition currently confirmed';
 if(token.entryDismissed||token.stage==='REJECTED'||token.stage==='EXPIRED')
  {state='NOT_MONITORED';reason='This token is no longer in active screening'}
 else if(!token.tracking){state='DATA_GAP';reason=pinned?
  'Entry remains pinned, but no live trade subscription is confirmed':
  'Trade subscription not yet confirmed; no current momentum assessment'}
 else if(!coverageOk){state='DATA_STALE';reason='No sufficiently recent trade; cannot infer selling or momentum from silence'}
 else if(pinned&&exitFlow){state='EXIT_WARNING';reason='Heavy 5-second sell volume overwhelms buys with multiple selling trades'}
 else if(pinned&&exitDrop){state='EXIT_WARNING';reason='Observed valuation drawdown plus sustained 15-second selling pressure'}
 else if(pinned&&weak){state='MOMENTUM_WEAKENING';reason='Recent sells exceed buys; monitor whether new demand absorbs distribution'}
 else if(pinned){state='ENTRY_OPPORTUNITY';reason=token.decision?.qualified?
  'Pinned entry with active setup; no adverse exit-flow condition observed':
  'Pinned entry under monitoring; original qualification does not guarantee current buy setup'}
 else if(runner){state='POTENTIAL_RUNNER';reason='Strong early 5-second SOL buying with several distinct wallets'};
 const metrics={
  asOf:now,fdvUsd:fdv,buys5s:w5.buys,sells5s:w5.sells,
  uniqueBuyers5s:w5.buyers,buySol5s:buy5,sellSol5s:sell5,
  netSol5s:net5,buySolPrev5s:prevBuy5,
  buyAcceleration5s:acceleration,buyWalletConcentration5s:buyerShare,
  buySol15s:buy15,sellSol15s:sell15,drawdownFromObservedPeakPct:peakDrop,
  observedEarlyBuyerSales:early,
  lastTradeAgeMs:age,
  coverageConfirmed:coverageOk,
  note:'Observed SOL volume and wallet addresses only. No confirmed insider relationships, execution price or future return.'
 };
 return {state,reason,metrics,runner,
  evidence:{buySol5s:buy5,buyers5s:w5.buyers,prev5sBuySol:prevBuy5,
   sellSol5s:sell5,sells5s:w5.sells,drawdownPct:peakDrop,
   earlySellerWallets:early.sellingWallets},at:now};
}

// Hysteresis for noisy 1–5 second windows; high-severity exits and data gaps are immediate.
export function transitionIntelligence(previous,assessment,now=Date.now(),rules=INTELLIGENCE_RULES){
 const prev=asObject(previous),old=typeof prev.state==='string'?prev.state:null;
 const candidate=assessment.state;
 const urgent=new Set(['EXIT_WARNING','DATA_GAP','DATA_STALE','NOT_MONITORED']);
 let state=candidate,reason=assessment.reason;
 let pendingState=null,pendingAt=null;
 if(old&&old!==candidate&&!urgent.has(candidate)){
  const movingOutOfWarning=old==='EXIT_WARNING'||old==='MOMENTUM_WEAKENING';
  const required=movingOutOfWarning?rules.recoverHoldMs:rules.transitionHoldMs;
  if(prev.pendingState===candidate&&Number.isFinite(prev.pendingAt)&&
   now-prev.pendingAt>=required){
   // Candidate has persisted through dwell period.
  }else{
   state=old;reason=prev.reason||reason;
   pendingState=candidate;
   pendingAt=prev.pendingState===candidate&&Number.isFinite(prev.pendingAt)?prev.pendingAt:now;
  }
 }
 const changed=old!==state;
 return {
  state,reason,metrics:assessment.metrics,
  since:changed?now:Number.isFinite(prev.since)?prev.since:now,
  lastChangeAt:changed?now:Number.isFinite(prev.lastChangeAt)?prev.lastChangeAt:now,
  pendingState,pendingAt,
  firstRunnerAt:state==='POTENTIAL_RUNNER'&&
   !Number.isFinite(prev.firstRunnerAt)?now:cleanFirst(prev.firstRunnerAt),
  firstExitWarningAt:state==='EXIT_WARNING'&&
   !Number.isFinite(prev.firstExitWarningAt)?now:cleanFirst(prev.firstExitWarningAt),
  transitions:(Number.isSafeInteger(prev.transitions)?prev.transitions:0)+(changed?1:0),
  changed
 };
}
