// Paper-only event-driven simulator. Never sends wallet actions or real orders.
// FDV is a proxy for token-price movement, not a verified executable quote.
export const DEFAULT_PAPER_RULES=Object.freeze({
 enabled:true,stakeUsd:100,entryMinUsd:6000,entryMaxUsd:8500,
 firstTargetUsd:10000,finalTargetUsd:15000,
 firstTakeFraction:0.7,entrySlippageBps:100,exitSlippageBps:100,
 feeBpsPerSide:30,maxEntryWaitMs:3500,maxLaunchAgeMs:30000,
 maxHoldMs:60000,quoteMaxAgeMs:90000,
 minBuyers3s:3,minBuySol3s:0.6,minBuySol5s:1,
 minNetSol3s:0.25,maxWalletConcentration:0.8,
 hardStopBufferPct:0.005,armBreakEvenGainPct:0.01
});
const finite=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const good=x=>finite(x)!==null&&x>0;
const rounded=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function signalAligned(x,r){
 const m=x.intelligence?.metrics||{};
 return x.tracking===true&&
  ['POTENTIAL_RUNNER','ENTRY_OPPORTUNITY'].includes(x.intelligence?.state)&&
  x.stage!=='REJECTED'&&x.stage!=='EXPIRED'&&!x.entryDismissed&&
  good(x.fdvUsd)&&x.fdvUsd>=r.entryMinUsd&&x.fdvUsd<=r.entryMaxUsd&&
  Number.isFinite(x.launchAt)&&x.now-x.launchAt<=r.maxLaunchAgeMs&&
  Number.isFinite(x.quoteAt)&&x.now-x.quoteAt<=r.quoteMaxAgeMs&&
  Number.isFinite(x.lastTradeAt)&&x.now-x.lastTradeAt<=1200&&
  Number.isFinite(m.buySol3s)&&m.buySol3s>=r.minBuySol3s&&
  Number.isFinite(m.buySol5s)&&m.buySol5s>=r.minBuySol5s&&
  Number.isFinite(m.netSol3s)&&m.netSol3s>=r.minNetSol3s&&
  Number.isFinite(m.uniqueBuyers3s)&&m.uniqueBuyers3s>=r.minBuyers3s&&
  (m.buyWalletConcentration5s===null||m.buyWalletConcentration5s===undefined||
   m.buyWalletConcentration5s<=r.maxWalletConcentration)&&
  m.coverageConfirmed===true;
}
const makeEvent=(action,p,now,extra={})=>({
 type:'paper_trade',at:now,mint:p.mint,action,
 status:p.status,entryFdvUsd:p.entryFdvUsd??null,
 lastObservedFdvUsd:p.lastObservedFdvUsd??null,
 realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 remainingFraction:p.remainingFraction??null,
 ...extra,paperOnly:true
});
function exitPosition(p,x,r,fraction,reason){
 const f=Math.min(p.remainingFraction,Math.max(0,fraction));
 if(f<=1e-9)return null;
 const rate=(r.exitSlippageBps+r.feeBpsPerSide)/10000;
 const proxySellPrice=x.fdvUsd*(1-r.exitSlippageBps/10000);
 const received=p.units*f*x.fdvUsd*(1-rate);
 const cost=p.stakeUsd*f;
 const gain=received-cost;
 const exit={at:x.now,observedFdvUsd:x.fdvUsd,proxyFdvUsd:proxySellPrice,
  fraction:rounded(f),proceedsUsd:rounded(received),costBasisUsd:rounded(cost),
  proxyPnlUsd:rounded(gain),reason,observedSequence:x.seq};
 p.exits.push(exit);
 p.realizedProxyPnlUsd=rounded(p.realizedProxyPnlUsd+gain);
 p.remainingFraction=rounded(Math.max(0,p.remainingFraction-f));
 p.lastObservedFdvUsd=x.fdvUsd;
 if(p.remainingFraction<=1e-6){p.remainingFraction=0;p.status='CLOSED';p.closedAt=x.now}
 return makeEvent('EXIT',p,x.now,{exit});
}
export function paperSummary(p,mark=null,r=DEFAULT_PAPER_RULES){
 if(!p)return null;
 const fdv=good(mark)?mark:p.lastObservedFdvUsd;
 let unrealized=null;
 if(p.status==='OPEN'&&good(fdv)&&good(p.entryFdvUsd)){
  unrealized=rounded(p.units*p.remainingFraction*fdv*
   (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-
   p.stakeUsd*p.remainingFraction);
 }
 return {status:p.status,signalAt:p.signalAt??null,openedAt:p.openedAt??null,
  closedAt:p.closedAt??null,entryFdvUsd:p.entryFdvUsd??null,
  entrySignalFdvUsd:p.signalFdvUsd??null,observedFdvUsd:good(fdv)?fdv:null,
  stakeUsd:p.stakeUsd??null,remainingFraction:p.remainingFraction??null,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,unrealizedProxyPnlUsd:unrealized,
  exits:p.exits??[],reason:p.reason||null,
  targets:[r.firstTargetUsd,r.finalTargetUsd],
  methodology:'FDV-ratio proxy after configured fee/slippage assumptions. No token execution, liquidity, spread, route, or guaranteed exit fill.',
  realOrders:false};
}
// Only new observed trade messages can create a proxy fill or exit.
// Periodic 1-second calls may expire unfilled intentions or flag a lost feed.
export function stepPaper(previous,x,r=DEFAULT_PAPER_RULES){
 let p=previous?structuredClone(previous):null;
 const events=[];
 if(!r.enabled)return {position:p,events};
 const isTick=!!x.isNewTrade&&Number.isSafeInteger(x.seq);
 if(!p){
  if(!isTick||!signalAligned(x,r))return {position:null,events};
  p={mint:x.mint,status:'PENDING_ENTRY',signalAt:x.now,
   signalSequence:x.seq,signalFdvUsd:x.fdvUsd,
   expiresAt:x.now+r.maxEntryWaitMs,entryFdvUsd:null,
   openedAt:null,closedAt:null,stakeUsd:r.stakeUsd,
   remainingFraction:0,units:0,realizedProxyPnlUsd:0,
   lastObservedFdvUsd:x.fdvUsd,bestObservedFdvUsd:x.fdvUsd,
   advanced:false,exits:[],reason:'Waiting for next observed transaction to simulate entry',
   ruleSnapshot:{...r}};
  events.push(makeEvent('SIGNAL',p,x.now,{signalFdvUsd:x.fdvUsd,
   observedSequence:x.seq,setup:x.intelligence?.state,
   evidence:{...x.intelligence?.metrics}}));
  return {position:p,events};
 }
 if(p.status==='PENDING_ENTRY'){
  if(x.now>p.expiresAt||x.tracking!==true||x.entryDismissed){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason=x.entryDismissed?'Manually dismissed':x.tracking!==true?
    'No confirmed subscription for paper fill':'Signal expired without next qualifying trade';
   events.push(makeEvent('CANCEL',p,x.now,{reason:p.reason}));
  }else if(isTick&&x.seq>p.signalSequence){
   if(!signalAligned(x,r)){
    p.status='CANCELLED';p.closedAt=x.now;
    p.reason='Next observed trade no longer met entry valuation and volume requirements';
    events.push(makeEvent('CANCEL',p,x.now,{reason:p.reason,observedSequence:x.seq}));
   }else{
    p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;p.entryFdvUsd=x.fdvUsd;
    p.entryProxyFdvUsd=x.fdvUsd*(1+r.entrySlippageBps/10000);
    p.units=p.stakeUsd/(x.fdvUsd*(1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
    p.remainingFraction=1;p.lastObservedFdvUsd=x.fdvUsd;
    p.bestObservedFdvUsd=x.fdvUsd;p.reason='Paper position open from NEXT observed trade (not the signal trade)';
    events.push(makeEvent('OPEN',p,x.now,{observedSequence:x.seq,
     assumedEntrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide}));
   }
  }
  return {position:p,events};
 }
 if(p.status!=='OPEN')return {position:p,events};
 if(x.entryDismissed){
  p.status='UNRESOLVED';p.closedAt=x.now;
  p.reason='Monitoring dismissed; open remainder has no simulated executable exit';
  events.push(makeEvent('UNRESOLVED',p,x.now,{reason:p.reason}));
  return {position:p,events};
 }
 if(!isTick||x.seq<=p.entrySequence||x.seq===p.lastExitSequence||
  x.tracking!==true||!good(x.fdvUsd)||!Number.isFinite(x.quoteAt)||
  x.now-x.quoteAt>r.quoteMaxAgeMs)return {position:p,events};
 p.lastObservedFdvUsd=x.fdvUsd;
 p.bestObservedFdvUsd=Math.max(p.bestObservedFdvUsd,x.fdvUsd);
 if(x.fdvUsd>=p.entryFdvUsd*(1+r.armBreakEvenGainPct))p.advanced=true;
 const risk=x.intelligence?.state;
 const afterEntry=x.fdvUsd<=p.entryFdvUsd&&p.advanced;
 const immediateLoss=x.fdvUsd<p.entryFdvUsd*(1-r.hardStopBufferPct);
 const heldTooLong=x.now-p.openedAt>=r.maxHoldMs;
 let exit=null;
 if(immediateLoss||afterEntry)
  exit=exitPosition(p,x,r,p.remainingFraction,immediateLoss?'BELOW_ENTRY':'RETURNED_TO_ENTRY');
 else if(risk==='EXIT_WARNING')
  exit=exitPosition(p,x,r,p.remainingFraction,'SELL_PRESSURE');
 else if(x.fdvUsd>=r.finalTargetUsd)
  exit=exitPosition(p,x,r,p.remainingFraction,'FINAL_TARGET');
 else if(x.fdvUsd>=r.firstTargetUsd&&p.remainingFraction>=0.999){
  exit=exitPosition(p,x,r,r.firstTakeFraction,'FIRST_TARGET');
 }else if(p.remainingFraction<0.999&&risk==='MOMENTUM_WEAKENING')
  exit=exitPosition(p,x,r,p.remainingFraction,'VOLUME_FADE_AFTER_PROFIT');
 else if(heldTooLong)
  exit=exitPosition(p,x,r,p.remainingFraction,'MAX_HOLD_OBSERVED');
 if(exit){p.lastExitSequence=x.seq;events.push(exit)}
 return {position:p,events};
}
