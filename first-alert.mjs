// Independent, observation-driven first-alert paper strategy.
import {assessEntryExecution,assessExitExecution,summarizeExecution,summarizeExecutionCohort} from './execution.mjs';
import {FIRST_ALERT_FUNDED_MODE} from './first-alert-account.mjs';
// No wallet, transaction submission or executable-order route.
const valid=x=>typeof x==='number'&&Number.isFinite(x);
const good=x=>valid(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_FIRST_ALERT_RULES=Object.freeze({
 enabled:true,stakeUsd:100,entrySlippageBps:100,exitSlippageBps:100,
 feeBpsPerSide:30,quoteMaxAgeMs:90000,maxEntryWaitMs:10000,
 // Opt-in for NEW First Alert trades only; historical snapshots keep
 // their prior logic. Trade receipt latency is NOT exchange-level HFT.
 sniperEnabled:false,sniperMinFdvUsd:4000,sniperMaxFdvUsd:6900,
 sniperProfitTargetPct:.08,sniperMaxHoldMs:6000
});
const event=(p,action,at,extra={})=>({
 type:'first_alert_trade',strategy:'FIRST_ALERT_ANY_SELL',
 mint:p.mint,at,action,status:p.status,
 alertAt:p.alertAt,alertFdvUsd:p.alertFdvUsd??null,
 entryFdvUsd:p.entryFdvUsd??null,realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 ...extra,paperOnly:true,shadowOnly:true
});
const fresh=(x,r)=>!!x.isNewTrade&&Number.isSafeInteger(x.seq)&&
 x.tracking===true&&(!r.sniperEnabled||x.coverageConfirmed===true)&&
 good(x.fdvUsd)&&valid(x.quoteAt)&&
 x.now>=x.quoteAt&&x.now-x.quoteAt<=(r.quoteMaxAgeMs??90000);
export function stepFirstAlert(previous,x,r=DEFAULT_FIRST_ALERT_RULES,{
 newAlert=false,firstSignal=null,canFund=true,fundingMode=null,
 maxModeledPoolImpactPct=10
}={}){
 const p=previous?structuredClone(previous):null,events=[];
 if(!r.enabled)return {position:p,events};
 const inSniperBand=fdv=>good(fdv)&&
  fdv>=r.sniperMinFdvUsd&&fdv<=r.sniperMaxFdvUsd;
 if(!p){
  // Only a NEW first alert may start a simulated strategy. Do not backfill
  // already-pinned historical entries on restart, which would invent a fill.
  if(!newAlert||!firstSignal||x.entryDismissed||!Number.isSafeInteger(x.seq))return {position:null,events};
  // A $7K–$11K baseline alert must never start a sniper position.
  if(r.sniperEnabled&&(!inSniperBand(firstSignal.capUsd)||
   !fresh(x,r)||!inSniperBand(x.fdvUsd)))return {position:null,events};
  const alertAt=valid(firstSignal.at)?firstSignal.at:x.now;
  const position={
   mint:x.mint,strategy:'FIRST_ALERT_ANY_SELL',status:'PENDING_ENTRY',
   alertAt,alertSequence:x.seq,alertFdvUsd:good(firstSignal.capUsd)?
    firstSignal.capUsd:good(x.fdvUsd)?x.fdvUsd:null,
   setupType:firstSignal.setupType||'UNKNOWN',
   sniperMode:r.sniperEnabled===true?'FIRST_ALERT_SNIPER_V1':null,
   entryFdvUsd:null,entrySequence:null,openedAt:null,closedAt:null,
   stakeUsd:r.stakeUsd,units:0,remainingFraction:0,
   fundingMode:fundingMode===FIRST_ALERT_FUNDED_MODE?FIRST_ALERT_FUNDED_MODE:null,
   realizedProxyPnlUsd:0,pendingExit:null,exits:[],
   lastObservedFdvUsd:null,peakObservedFdvUsd:null,reason:'First alert recorded; waiting for next confirmed observed trade',
   ruleSnapshot:{...r}
  };
  events.push(event(position,'ALERT',x.now,{
   observedSequence:x.seq,setupType:position.setupType,
   note:r.sniperEnabled?
    'Independent $4K-$6.9K sniper alert, paper only. Awaiting distinct later trade in range; no same-tick fills.':
    'First qualifying watchlist alert. No same-tick or retroactive paper purchase.'}));
  return {position,events};
 }
 if(p.status==='PENDING_ENTRY'){
  if(x.entryDismissed||x.now>p.alertAt+(r.maxEntryWaitMs??10000)){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason=x.entryDismissed?'MANUAL_DISMISS_BEFORE_FIRST_ALERT_ENTRY':'NO_NEXT_OBSERVED_TRADE_WITHIN_ENTRY_WINDOW';
   events.push(event(p,'CANCEL',x.now,{reason:p.reason,waitedMs:x.now-p.alertAt}));
  }else if(fresh(x,r)&&x.seq>p.alertSequence&&x.now>=p.alertAt){
   // Strict NEXT-observed-trade limit: do not chase price beyond max,
   // nor backfill a lower earlier price when the first later tick is $11K.
   // Cancel the candidate outright instead of waiting for a later dump.
   if(r.sniperEnabled&&!inSniperBand(x.fdvUsd)){
    p.status='CANCELLED';p.closedAt=x.now;
    p.reason='SNIPER_NEXT_TRADE_OUTSIDE_4000_6900';
    events.push(event(p,'CANCEL',x.now,{reason:p.reason,
     observedSequence:x.seq,observedFdvUsd:x.fdvUsd,
     maxEntryFdvUsd:r.sniperMaxFdvUsd,
     note:'Strict $6,900 maximum at the next actual trade observation. No paper buy or cash reservation.'}));
    return {position:p,events};
   }
   // Any first observed trade direction qualifies; preserve baseline rule.
   // Funded entries are separately cash-gated. Unknown liquidity is NEVER
   // treated as verified, while a confirmed modeled high-impact estimate
   // is an explicit negative observation rather than a pretend fill.
   const modeled=assessEntryExecution({
    stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,evidence:x.executionEvidence,
    entrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide
   });
   const funded=p.fundingMode===FIRST_ALERT_FUNDED_MODE;
   const expensive=modeled.status==='MODEL_ONLY'&&
    valid(modeled.model?.impactPct)&&modeled.model.impactPct>maxModeledPoolImpactPct;
   if(funded&&(!canFund||expensive)){
    p.status='CANCELLED';p.closedAt=x.now;
    p.reason=!canFund?'INSUFFICIENT_FIRST_ALERT_ACCOUNT_CASH':
     'MODELED_POOL_IMPACT_EXCEEDS_ACCOUNT_LIMIT';
    p.entryExecution=modeled;
    events.push(event(p,'CANCEL',x.now,{
     reason:p.reason,observedSequence:x.seq,modeledImpactPct:modeled.model?.impactPct??null,
     note:'No cash reserved and no paper buy fill; no historical/retroactive entry.'}));
    return {position:p,events};
   }
   p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;
   p.entryFdvUsd=x.fdvUsd;
   p.entryExecution=modeled;
   p.entryProxyFdvUsd=x.fdvUsd*(1+r.entrySlippageBps/10000);
   p.units=p.stakeUsd/(x.fdvUsd*
    (1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
   p.remainingFraction=1;p.lastObservedFdvUsd=x.fdvUsd;
   p.peakObservedFdvUsd=x.fdvUsd;
   p.entryLagMs=x.now-p.alertAt;
   p.entryTradeSide=x.tradeSide||null;
   p.reason='Entered at the NEXT confirmed observed trade after the first watchlist alert';
   events.push(event(p,'OPEN',x.now,{
    observedSequence:x.seq,waitedMs:p.entryLagMs,
    tradeSide:x.tradeSide??null,
    assumedEntrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide,
    entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,
    fundingMode:p.fundingMode,
    executionVerified:false,
    note:'Funded paper-only buy at next distinct observed trade; FDV/slippage proxy is not an executable order price.'}));
   // If the first post-alert trade is itself a SELL, we can only learn that
   // after our proxy entry observation. React immediately, but do not fill on
   // that same trade. The following trade is the earliest possible exit proxy.
   if(x.tradeSide==='sell'){
    p.pendingExit={reason:'FIRST_OBSERVED_SELL',triggerAt:x.now,
     triggerSequence:x.seq,triggerFdvUsd:x.fdvUsd,triggerTradeSide:'sell'};
    p.reason='First post-alert trade was a sell; exit queued for the next trade';
    events.push(event(p,'EXIT_INTENT',x.now,{
     reason:'FIRST_OBSERVED_SELL',observedSequence:x.seq,
     triggerFdvUsd:x.fdvUsd,tradeSide:'sell',
     note:'Sell first observed at paper entry; exit awaits a later trade.'}));
   }
  }
  return {position:p,events};
 }
 if(p.status==='OPEN'){
  if(x.entryDismissed){
   p.status='UNRESOLVED';p.closedAt=x.now;p.reason='Monitoring dismissed before observed exit fill';
   events.push(event(p,'UNRESOLVED',x.now,{reason:p.reason}));
   return {position:p,events};
  }
  if(!fresh(x,r)||x.seq<=p.entrySequence)return {position:p,events};
  p.lastObservedFdvUsd=x.fdvUsd;
  p.peakObservedFdvUsd=Math.max(p.peakObservedFdvUsd||0,x.fdvUsd);
  if(p.pendingExit){
   // A separately received trade can share the same wall-clock millisecond.
   // The sequence, not timestamp inequality, establishes causality.
   if(x.seq>p.pendingExit.triggerSequence&&x.now>=p.pendingExit.triggerAt){
    const intent=p.pendingExit;
    const rate=(r.exitSlippageBps+r.feeBpsPerSide)/10000;
    const proceeds=p.units*x.fdvUsd*(1-rate);
    const pnl=proceeds-p.stakeUsd;
    const exit={
     at:x.now,reason:intent.reason,fraction:1,
     observedFdvUsd:x.fdvUsd,proxyFdvUsd:x.fdvUsd*(1-r.exitSlippageBps/10000),
     proceedsUsd:round(proceeds),costBasisUsd:p.stakeUsd,
     proxyPnlUsd:round(pnl),observedSequence:x.seq,
     execution:assessExitExecution({
      entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,
      fraction:1,evidence:x.executionEvidence,
      exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide
     }),
     triggerAt:intent.triggerAt,triggerSequence:intent.triggerSequence,
     triggerFdvUsd:intent.triggerFdvUsd,triggerTradeSide:intent.triggerTradeSide,
     coverageGapAfterTrigger:!!intent.coverageGapAfterTrigger,
     waitMs:x.now-intent.triggerAt
    };
    p.exits.push(exit);p.status='CLOSED';p.closedAt=x.now;
    p.realizedProxyPnlUsd=round(pnl);p.remainingFraction=0;
    p.lastExitReason=intent.reason;p.lastExitObservedFdvUsd=x.fdvUsd;
    p.lastExitSequence=x.seq;p.pendingExit=null;
    p.postExitPeakObservedFdvUsd=x.fdvUsd;
    p.postExitTroughObservedFdvUsd=x.fdvUsd;
    p.postExitObservedTrades=0;
    p.reason='Closed on next observed trade after '+intent.reason.replaceAll('_',' ').toLowerCase();
    events.push(event(p,'EXIT',x.now,{exit,reason:intent.reason,
     observedSequence:x.seq,triggerFdvUsd:intent.triggerFdvUsd}));
   }
   return {position:p,events};
  }
  let reason=null;
  if(x.tradeSide==='sell')reason='FIRST_OBSERVED_SELL';
  else if(x.fdvUsd<p.entryFdvUsd)reason='FDV_BELOW_ENTRY';
  else if(r.sniperEnabled&&x.fdvUsd>=
   p.entryFdvUsd*(1+r.sniperProfitTargetPct))
   reason='SNIPER_FAST_PROFIT_TARGET';
  else if(r.sniperEnabled&&x.now-p.openedAt>=r.sniperMaxHoldMs)
   reason='SNIPER_MAX_HOLD';
  // Intent is NOT a fill. A distinct later received trade must still
  // supply the exit FDV proxy; there is no claim of real HFT execution.
  if(reason){
   p.pendingExit={
    reason,triggerAt:x.now,triggerSequence:x.seq,
    triggerFdvUsd:x.fdvUsd,triggerTradeSide:x.tradeSide||null
   };
   p.reason='Exit intent: '+reason.replaceAll('_',' ').toLowerCase()+
    '; waiting for next observed trade to simulate fill';
   events.push(event(p,'EXIT_INTENT',x.now,{
    reason,observedSequence:x.seq,
    triggerFdvUsd:x.fdvUsd,tradeSide:x.tradeSide||null,
    note:'A sell or below-entry valuation triggers immediately; an observed later trade is required to simulate exit.'}));
  }
  return {position:p,events};
 }
 if(p.status==='CLOSED'&&fresh(x,r)&&x.seq>(p.lastExitSequence??p.entrySequence??0)&&
  x.now>=(p.closedAt??0)){
  p.postExitObservedTrades=(p.postExitObservedTrades||0)+1;
  p.lastObservedFdvUsd=x.fdvUsd;
  p.postExitPeakObservedFdvUsd=Math.max(p.postExitPeakObservedFdvUsd||0,x.fdvUsd);
  p.postExitTroughObservedFdvUsd=Math.min(p.postExitTroughObservedFdvUsd??x.fdvUsd,x.fdvUsd);
 }
 return {position:p,events};
}
export function advanceFirstAlertLedger(positions,x,r=DEFAULT_FIRST_ALERT_RULES,options={}){
 const prior=positions.get(x.mint)||null;
 const {position,events}=stepFirstAlert(prior,x,r,options);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)positions.set(x.mint,position);
 return {position,events,changed};
}
export function firstAlertSummary(p){
 if(!p)return null;
 let unrealizedProxyPnlUsd=null;
 if(p.status==='OPEN'&&good(p.lastObservedFdvUsd)&&good(p.units)){
  const r=p.ruleSnapshot||DEFAULT_FIRST_ALERT_RULES;
  unrealizedProxyPnlUsd=round(p.units*p.lastObservedFdvUsd*
   (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-p.stakeUsd);
 }
 return {
  strategy:'FIRST_ALERT_ANY_SELL',paperOnly:true,shadowOnly:true,realOrders:false,
  status:p.status,alertAt:p.alertAt,alertFdvUsd:p.alertFdvUsd??null,
  setupType:p.setupType,openedAt:p.openedAt??null,closedAt:p.closedAt??null,
  entryFdvUsd:p.entryFdvUsd??null,entrySequence:p.entrySequence??null,
  entryLagMs:p.entryLagMs??null,
  fundingMode:p.fundingMode??null,
  accountFunded:p.fundingMode===FIRST_ALERT_FUNDED_MODE,
  lastObservedFdvUsd:p.lastObservedFdvUsd??null,
  lastExitObservedFdvUsd:p.lastExitObservedFdvUsd??null,
  lastExitReason:p.lastExitReason??null,
  pendingExit:p.pendingExit??null,exits:p.exits??[],
  execution:summarizeExecution(p),
  stakeUsd:p.stakeUsd,remainingFraction:p.remainingFraction,
  sniperMode:p.sniperMode??null,
  sniperEntryBandUsd:p.sniperMode?[p.ruleSnapshot?.sniperMinFdvUsd,
   p.ruleSnapshot?.sniperMaxFdvUsd]:null,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd,
  unrealizedProxyPnlUsd,
  peakObservedFdvUsd:p.peakObservedFdvUsd??null,
  postExitPeakObservedFdvUsd:p.postExitPeakObservedFdvUsd??null,
  postExitTroughObservedFdvUsd:p.postExitTroughObservedFdvUsd??null,
  postExitObservedTrades:p.postExitObservedTrades??0,
  reason:p.reason,
  note:p.sniperMode?
   'Sniper FIFO: first observed sell, below-entry valuation, 8% target or 6s hold creates an EXIT INTENT; a later distinct observed trade is required for a paper proxy fill. No genuine HFT or guaranteed fill.':
   'Any observed SELL or FDV below entry creates an exit intent; next confirmed trade supplies a proxy fill. Missing observations cannot guarantee an exit.'
 };
}
export function summarizeFirstAlert(firstAlerts,paperPositions,enabled=true){
 const all=[...firstAlerts.values()];
 const closed=all.filter(p=>p.status==='CLOSED');
 const paired=closed.filter(p=>paperPositions.get(p.mint)?.status==='CLOSED');
 const sum=a=>round(a.reduce((total,p)=>total+(p.realizedProxyPnlUsd||0),0));
 const pairedPaper=sum(paired.map(p=>paperPositions.get(p.mint)));
 const sniper=all.filter(p=>p.sniperMode==='FIRST_ALERT_SNIPER_V1');
 const sniperFilled=sniper.filter(p=>good(p.entryFdvUsd));
 const sniperClosed=sniper.filter(p=>p.status==='CLOSED');
 const avg=values=>values.length?round(values.reduce((n,x)=>n+x,0)/values.length):null;
 const entryLags=sniperFilled.map(p=>p.entryLagMs).filter(valid);
 const exitLags=sniperClosed.flatMap(p=>(p.exits||[]).map(e=>e.waitMs)).filter(valid);
 return {
  enabled,strategy:'FIRST_ALERT_ANY_SELL',
  sniper:{
   mode:'FIRST_ALERT_SNIPER_V1',signalCount:sniper.length,
   filled:sniperFilled.length,closed:sniperClosed.length,
   cancelledCap:sniper.filter(p=>
    p.reason==='SNIPER_NEXT_TRADE_OUTSIDE_4000_6900').length,
   cancelledTimeout:sniper.filter(p=>
    p.reason==='NO_NEXT_OBSERVED_TRADE_WITHIN_ENTRY_WINDOW').length,
   maxObservedEntryFdvUsd:sniperFilled.length?
    Math.max(...sniperFilled.map(p=>p.entryFdvUsd)):null,
   meanSignalToEntryMs:avg(entryLags),
   meanExitIntentToNextTradeMs:avg(exitLags),
   observedProfitTargetExits:sniperClosed.filter(p=>
    p.lastExitReason==='SNIPER_FAST_PROFIT_TARGET').length,
   observedTimeTriggeredExits:sniperClosed.filter(p=>
    p.lastExitReason==='SNIPER_MAX_HOLD').length,
   note:'These are receipt-time paper observation latencies, not swap execution or network latency measurements.'
  },
  total:all.length,pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  open:all.filter(p=>p.status==='OPEN').length,closed:closed.length,
  cancelled:all.filter(p=>p.status==='CANCELLED').length,
  unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  pendingExits:all.filter(p=>p.status==='OPEN'&&p.pendingExit).length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:sum(closed),
  executionQuality:summarizeExecutionCohort(all),
  firstSellExits:closed.filter(p=>p.lastExitReason==='FIRST_OBSERVED_SELL').length,
  belowEntryExits:closed.filter(p=>p.lastExitReason==='FDV_BELOW_ENTRY').length,
  pairedWithPaper:paired.length,pairedFirstAlertPnlUsd:sum(paired),
  pairedPaperPnlUsd:pairedPaper,
  pairedDifferenceUsd:round(sum(paired)-pairedPaper),
  note:'First-alert and primary paper strategies can trade DIFFERENT tokens and at DIFFERENT entries. All-trade P&L is not a fair paired comparison; paired results only include mints closed in both.'
 };
}
