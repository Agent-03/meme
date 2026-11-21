// Fast, research-only Solana launch momentum and exit-risk intelligence.
// Observations come from received PumpDev trade messages. No orders or price guarantees.
import {rollup} from './market.mjs';

export const INTELLIGENCE_RULES=Object.freeze({
 runnerMinBuys3s:3,runnerMinBuyers3s:3,runnerMinBuySol3s:0.6,
 runnerMinBuySol5s:1.0,runnerMinNetSol3s:0.25,
 runnerMaxFdvUsd:25000,runnerMaxAgeMs:90000,
 firstBurstAgeMs:3500,minimumPreviousBuySol:0.15,
 fastEntryMinUsd:6000,fastEntryMaxUsd:10000,
 targetMinUsd:10000,targetMaxUsd:11000,targetMinLift:0.12,
 fadeMinPriorBuySol3s:0.65,fadeCurrentToPriorRatio:0.42,
 cautionMinSells5s:3,cautionMinSellSol5s:0.45,cautionSellFactor5s:1.35,
 exitMinSells5s:5,exitMinSellSol5s:1.0,exitSellFactor5s:2.0,
 exitDrawdownPct:0.25,exitDrawdownSellSol15s:0.5,
 staleAfterMs:5000,recoverHoldMs:1800,transitionHoldMs:400
});
const valid=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const sol=x=>valid(x)!==null&&x>=0?x:null;
const round=(x,n=3)=>x===null?null:Math.round(x*10**n)/10**n;
const asObject=x=>x&&typeof x==='object'?x:{};
const within=(trades,now,duration)=>trades.filter(t=>t.at>=now-duration&&t.at<=now);
function concentratedBuying(trades,now){
 const buys=within(trades,now,5000).filter(t=>t.side==='buy'&&sol(t.sol)!==null&&t.wallet);
 const volume=new Map();for(const b of buys)volume.set(b.wallet,(volume.get(b.wallet)||0)+b.sol);
 const total=[...volume.values()].reduce((a,b)=>a+b,0);
 return total>0?Math.max(...volume.values())/total:null;
}
function earlyWalletSales(trades,launchAt,now){
 const early=new Set(trades.filter(t=>t.side==='buy'&&t.wallet&&t.at<=launchAt+5000).map(t=>t.wallet));
 const selling=within(trades,now,15000).filter(t=>t.side==='sell'&&early.has(t.wallet));
 return {observedEarlyWallets:early.size,sellingWallets:new Set(selling.map(t=>t.wallet)).size,
  sellSol:round(selling.reduce((x,t)=>x+(sol(t.sol)??0),0)),
  ownerLinksVerified:false,coverage:'partial'};
}
export function evaluateIntelligence(t,now=Date.now(),solUsd=null,rules=INTELLIGENCE_RULES){
 const trades=Array.isArray(t.trades)?t.trades:[];
 const w3=rollup(trades,3000,now),w5=rollup(trades,5000,now),w15=rollup(trades,15000,now);
 const previous3=rollup(trades.filter(x=>x.at<now-3000),3000,now-3000);
 const last=trades.at(-1),lastAge=last?Math.max(0,now-last.at):null;
 const pinned=Number.isFinite(t.entryPinnedAt)&&!t.entryDismissed;
 const cap=valid(t.capSol),usd=valid(solUsd);
 const fdv=cap!==null&&usd!==null&&usd>0?cap*usd:null;
 const entryFdv=valid(t.firstSignal?.capUsd);
 const peak=valid(t.peakCapSol);
 const drawdown=peak!==null&&peak>0&&cap!==null?Math.max(0,(peak-cap)/peak):null;
 const buy3=sol(w3.buySol),sell3=sol(w3.sellSol);
 const buy5=sol(w5.buySol),sell5=sol(w5.sellSol);
 const buy15=sol(w15.buySol),sell15=sol(w15.sellSol);
 const prevBuy3=sol(previous3.buySol);
 const previousRatio=buy3!==null&&prevBuy3!==null&&prevBuy3>0?buy3/prevBuy3:null;
 const ageLaunch=now-(t.launched??now);
 const buyerConcentration=concentratedBuying(trades,now);
 const fastEntryFlow=w3.buys>=2&&w3.buyers>=2&&buy3!==null&&sell3!==null&&
  buy3>=0.35&&buy3>sell3&&(ageLaunch<=rules.firstBurstAgeMs||
  (prevBuy3!==null&&prevBuy3>=0.12));
 const early=earlyWalletSales(trades,t.launched??now,now);
 const fresh=t.tracking===true&&lastAge!==null&&lastAge<=rules.staleAfterMs;
 const volumeEveryWindow=buy3!==null&&buy3>=rules.runnerMinBuySol3s&&
  (ageLaunch<=rules.firstBurstAgeMs||
   (prevBuy3!==null&&prevBuy3>=rules.minimumPreviousBuySol));
 const runner=fresh&&!pinned&&ageLaunch<=rules.runnerMaxAgeMs&&
  fdv!==null&&fdv<=rules.runnerMaxFdvUsd&&
  w3.buys>=rules.runnerMinBuys3s&&w3.buyers>=rules.runnerMinBuyers3s&&
  buy3!==null&&sell3!==null&&buy3-sell3>=rules.runnerMinNetSol3s&&
  buy5!==null&&buy5>=rules.runnerMinBuySol5s&&volumeEveryWindow&&
  (buyerConcentration===null||buyerConcentration<=0.80);
 // With a continuous-flow strategy, the absence of *new* buys matters,
 // but only with recent trades; a disconnected feed must not masquerade as fading.
 const volumeFade=fresh&&pinned&&prevBuy3!==null&&
  prevBuy3>=rules.fadeMinPriorBuySol3s&&buy3!==null&&
  buy3/prevBuy3<=rules.fadeCurrentToPriorRatio&&w3.buys<previous3.buys;
 // A drop in 3-second buying is not by itself a bearish reversal if the
 // actual 5-second SOL flow still favors buyers and the FDV is holding.
 const volumeFadeConfirmed=volumeFade&&(
  (buy5!==null&&sell5!==null&&sell5>=buy5*0.85)||
  (drawdown!==null&&drawdown>=0.07));
 const sellHeavy=fresh&&pinned&&w5.sells>=rules.cautionMinSells5s&&
  sell5!==null&&buy5!==null&&sell5>=rules.cautionMinSellSol5s&&
  sell5>=buy5*rules.cautionSellFactor5s;
 const exitFlow=fresh&&pinned&&w5.sells>=rules.exitMinSells5s&&sell5!==null&&
  buy5!==null&&sell5>=rules.exitMinSellSol5s&&sell5>=buy5*rules.exitSellFactor5s;
 const exitDrop=fresh&&pinned&&drawdown!==null&&
  drawdown>=rules.exitDrawdownPct&&w15.sells>=3&&sell15!==null&&buy15!==null&&
  sell15>=rules.exitDrawdownSellSol15s&&sell15>=buy15*1.2;
 const targetReached=fresh&&pinned&&entryFdv!==null&&entryFdv>0&&
  fdv!==null&&entryFdv<rules.targetMinUsd&&
  fdv>=rules.targetMinUsd&&fdv/entryFdv>=1+rules.targetMinLift;
 let state='SCANNING',reason='Measuring sustained observed SOL buying and wallet breadth';
 if(t.entryDismissed||t.stage==='REJECTED'||t.stage==='EXPIRED'){
  state='NOT_MONITORED';reason='No active research subscription';
 }else if(!t.tracking){
  state='DATA_GAP';reason=pinned?'Entry is pinned but the live trade subscription is unavailable':
   'Waiting for confirmed trade stream';
 }else if(!fresh){
  state='DATA_STALE';reason='Live stream has no recent trade; cannot infer demand or selling from silence';
 }else if(exitFlow){
  state='EXIT_WARNING';reason='Multiple sells and heavy 5-second sell SOL volume overwhelm buyers';
 }else if(exitDrop){
  state='EXIT_WARNING';reason='Observed valuation drawdown and substantial 15-second selling pressure';
 }else if(volumeFadeConfirmed){
  state='MOMENTUM_WEAKENING';reason='3-second buying volume has dropped sharply versus the previous 3 seconds';
 }else if(sellHeavy){
  state='MOMENTUM_WEAKENING';reason='Selling SOL volume exceeds buying in the last 5 seconds';
 }else if(targetReached){
  state='EXIT_ZONE_WATCH';reason=fdv>rules.targetMaxUsd?
   'Observed FDV has moved above the preferred $10K–$11K exit-watch zone':
   'Observed FDV reached the preferred $10K–$11K exit-watch zone';
 }else if(pinned){
  state=t.decision?.qualified&&fastEntryFlow&&fdv!==null&&fdv>=rules.fastEntryMinUsd&&
   fdv<=rules.fastEntryMaxUsd?'ENTRY_OPPORTUNITY':'PINNED_MONITORING';
  reason=state==='ENTRY_OPPORTUNITY'?
   'Pinned qualified setup in the fast $6K–$10K FDV entry-watch zone':
   'Entry stays pinned; current conditions do not establish a fresh entry';
 }else if(runner){
  state='POTENTIAL_RUNNER';reason=ageLaunch<=rules.firstBurstAgeMs&&prevBuy3===null?
   'Fast launch burst with broad buying; multi-window continuity not yet established':
   'Sustained SOL buying across short windows with broad wallet participation';
 }
 const metrics={
  asOf:now,fdvUsd:fdv,entryFdvUsd:entryFdv,buys3s:w3.buys,sells3s:w3.sells,
  buySol3s:buy3,sellSol3s:sell3,netSol3s:buy3!==null&&sell3!==null?buy3-sell3:null,
  uniqueBuyers3s:w3.buyers,buys5s:w5.buys,sells5s:w5.sells,
  uniqueBuyers5s:w5.buyers,buySol5s:buy5,sellSol5s:sell5,
  volumeComplete3s:w3.volumeComplete,volumeComplete5s:w5.volumeComplete,
  volumeComplete15s:w15.volumeComplete,
  missingSellVolume3s:w3.missingSellVolumeMessages,
  missingSellVolume5s:w5.missingSellVolumeMessages,
  buySolPrevious3s:prevBuy3,continuousBuyRatio3s:previousRatio,
  buyWalletConcentration5s:buyerConcentration,fastEntryFlow,volumeFade,volumeFadeConfirmed,
  buySol15s:buy15,sellSol15s:sell15,drawdownFromObservedPeakPct:drawdown,
  earlyBuyerSales:early,observedEarlyBuyerSales:early,lastTradeAgeMs:lastAge,coverageConfirmed:fresh,
  targetZoneUsd:[rules.targetMinUsd,rules.targetMaxUsd],
  researchOnly:true,note:'No confirmed insider relationships. SOL volume and distinct wallet addresses are observed, not verified independent ownership; FDV is not an executable sale price.'
 };
 return {state,reason,metrics,runner,at:now,
  evidence:{buySol3s:buy3,previous3sBuySol:prevBuy3,
   uniqueBuyers3s:w3.buyers,buys3s:w3.buys,sells3s:w3.sells,
   buys5s:w5.buys,sells5s:w5.sells,buySol5s:buy5,sellSol5s:sell5,
   drawdownPct:drawdown,fdvUsd:fdv,entryFdvUsd:entryFdv,
   observedEarlySellerWallets:early.sellingWallets}};
}

// 400ms to limit momentary 3-second fluctuations; urgent risk and target-zone
// signals are immediate and recovery from warnings requires 1.8s of improved flow.
export function transitionIntelligence(previous,evaluation,now=Date.now(),rules=INTELLIGENCE_RULES){
 const prev=asObject(previous),old=typeof prev.state==='string'?prev.state:null;
 const candidate=evaluation.state;
 const immediate=new Set(['EXIT_WARNING','DATA_GAP','DATA_STALE','NOT_MONITORED','EXIT_ZONE_WATCH']);
 let state=candidate,reason=evaluation.reason,pendingState=null,pendingAt=null;
 if(old&&candidate!==old&&!immediate.has(candidate)){
  const recover=old==='EXIT_WARNING'||old==='MOMENTUM_WEAKENING';
  const dwell=recover?rules.recoverHoldMs:rules.transitionHoldMs;
  if(prev.pendingState===candidate&&Number.isFinite(prev.pendingAt)&&now-prev.pendingAt>=dwell){
   // Candidate persisted; transition may proceed.
  }else{
   state=old;reason=prev.reason||reason;
   pendingState=candidate;
   pendingAt=prev.pendingState===candidate&&Number.isFinite(prev.pendingAt)?prev.pendingAt:now;
  }
 }
 const changed=old!==state;
 const firstRunnerAt=state==='POTENTIAL_RUNNER'&&!Number.isFinite(prev.firstRunnerAt)?
  now:Number.isFinite(prev.firstRunnerAt)?prev.firstRunnerAt:null;
 const firstExitWarningAt=state==='EXIT_WARNING'&&!Number.isFinite(prev.firstExitWarningAt)?
  now:Number.isFinite(prev.firstExitWarningAt)?prev.firstExitWarningAt:null;
 return {state,reason,metrics:evaluation.metrics,since:changed?now:prev.since??now,
  lastChangeAt:changed?now:prev.lastChangeAt??now,pendingState,pendingAt,
  firstRunnerAt,firstExitWarningAt,
  transitions:(Number.isSafeInteger(prev.transitions)?prev.transitions:0)+(changed?1:0),
  changed};
}
