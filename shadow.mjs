// Independent, research-only counterfactual. No orders, no actual paper rule changes.
// Both strategies start from the SAME simulated entry and observe the SAME stream.
import {advancePaperLedger,paperSummary,DEFAULT_PAPER_RULES} from './paper.mjs';
import {summarizeExecutionCohort} from './execution.mjs';
const rounded=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
const tag=e=>({...e,type:'shadow_trade',strategy:'FAST_MOMENTUM_FAILURE',
 shadowOnly:true,paperOnly:true});
export function advanceShadowLedger(shadows,actual,x,rules=DEFAULT_PAPER_RULES,{
 enabled=true,openedOnThisTick=false
}={}){
 if(!enabled)return {position:shadows.get(x.mint)||null,events:[],changed:false};
 const prior=shadows.get(x.mint)||null;
 if(!prior){
  if(!openedOnThisTick||actual?.status!=='OPEN')return {position:null,events:[],changed:false};
  // This timestamp is the original paper entry, NOT a fresh independent fill.
  const initial=structuredClone(actual);
  initial.shadowRuleSnapshot={...rules,
   shadowEarlyExitEnabled:true,postExitMonitorEnabled:false,
   exitRequiresNextTrade:true};
  initial.shadowFailureSamples=0;initial.lastShadowFailureSampleAt=null;
  shadows.set(x.mint,initial);
  return {position:initial,changed:true,events:[tag({
   type:'paper_trade',action:'OPEN',at:x.now,mint:x.mint,
   status:initial.status,entryFdvUsd:initial.entryFdvUsd,
   entrySequence:initial.entrySequence,route:initial.route,
   entryExecution:initial.entryExecution??null,
   stakeUsd:initial.stakeUsd,
   note:'Shadow copies the same observed paper entry and execution evidence; no additional simulated purchase'})]};
 }
 const {position,events,changed}=advancePaperLedger(shadows,x,{
  ...rules,...(prior.shadowRuleSnapshot||{}),
  shadowEarlyExitEnabled:true,postExitMonitorEnabled:false,
  exitRequiresNextTrade:true});
 return {position,events:events.map(tag),changed};
}
export function shadowSummary(p,rules=DEFAULT_PAPER_RULES){
 if(!p)return null;
 return {...paperSummary(p,null,p.shadowRuleSnapshot||rules),
  strategy:'FAST_MOMENTUM_FAILURE',shadowOnly:true,realOrders:false,
  momentumFailureSamples:p.shadowFailureSamples??0};
}
export function summarizeShadowComparison(actualPositions,shadowPositions,enabled=true){
 let paired=0,baselinePnl=0,shadowPnl=0,baselineWins=0,shadowWins=0;
 let incomplete=0,fastPaired=0,earlyFailureExits=0;
 for(const [mint,shadow] of shadowPositions){
  const actual=actualPositions.get(mint);
  if(!actual||shadow.openedAt!==actual.openedAt||
   shadow.entryFdvUsd!==actual.entryFdvUsd){incomplete++;continue}
  if(shadow.status!=='CLOSED'||actual.status!=='CLOSED'){incomplete++;continue}
  paired++;
  if(actual.route==='FAST_VOLUME')fastPaired++;
  const a=actual.realizedProxyPnlUsd||0,b=shadow.realizedProxyPnlUsd||0;
  baselinePnl+=a;shadowPnl+=b;
  if(a>0)baselineWins++;
  if(b>0)shadowWins++;
  if(shadow.exits?.some(exit=>exit.reason==='EARLY_MOMENTUM_FAILURE_SHADOW'))
   earlyFailureExits++;
 }
 return {enabled,strategy:'FAST_MOMENTUM_FAILURE',paired,
  executionQuality:summarizeExecutionCohort(shadowPositions.values()),
  fastPaired,incomplete,earlyFailureExits,
  baselinePnlUsd:rounded(baselinePnl),shadowPnlUsd:rounded(shadowPnl),
  pnlDifferenceUsd:rounded(shadowPnl-baselinePnl),
  baselineWins,shadowWins,
  note:'Paired closed trades only, with identical observed entry. Historical positions are not backfilled. Shadow is not real paper execution, nor evidence of expected future profit.'};
}
