// Dedicated paper-only account for Selective First Alert v2.1.
// Cash is reconstructed from the durable v2.1 ledger. Never merges accounts
// from counterfactual strategies, places orders, or assumes exit intents filled.
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_V21_ACCOUNT_RULES=Object.freeze({
 startingCashUsd:1000,stakeUsd:50
});
export function v21PaperAccount(positions=new Map(),rules=DEFAULT_V21_ACCOUNT_RULES){
 const all=positions instanceof Map?[...positions.values()]:Array.isArray(positions)?positions:[];
 const initial=rules.startingCashUsd,stake=rules.stakeUsd;
 if(!finite(initial)||initial<=0||!finite(stake)||stake<=0||stake>initial)
  throw Error('Invalid Selective 2.1 account balance / entry stake');
 let spent=0,proceeds=0,realized=0,openCost=0,unresolvedCost=0,mark=0,
  unpricedOpen=0,closed=0,open=0,unresolved=0,wins=0,losses=0;
 for(const p of all){
  if(!finite(p.stakeUsd)||!finite(p.entryFdvUsd)||!finite(p.openedAt)||
   !['OPEN','CLOSED','UNRESOLVED'].includes(p.status))continue;
  spent+=p.stakeUsd;
  let basisExited=0,exitProceeds=0;
  for(const e of p.exits||[]){
   if(!finite(e.proceedsUsd)||!finite(e.costBasisUsd))continue;
   exitProceeds+=e.proceedsUsd;basisExited+=e.costBasisUsd;
  }
  proceeds+=exitProceeds;realized+=exitProceeds-basisExited;
  const residual=Math.max(0,p.stakeUsd-basisExited);
  if(p.status==='OPEN'){
   open++;openCost+=residual;
   const fraction=finite(p.remainingFraction)?p.remainingFraction:residual/p.stakeUsd;
   if(finite(p.units)&&finite(p.lastObservedFdvUsd)&&p.lastObservedFdvUsd>0&&
    finite(p.ruleSnapshot?.exitSlippageBps)&&finite(p.ruleSnapshot?.feeBpsPerSide)){
    mark+=p.units*fraction*p.lastObservedFdvUsd*
     (1-(p.ruleSnapshot.exitSlippageBps+p.ruleSnapshot.feeBpsPerSide)/10000);
   }else unpricedOpen++;
  }
  if(p.status==='UNRESOLVED'){unresolved++;unresolvedCost+=residual;unpricedOpen++}
  if(p.status==='CLOSED'){closed++;
   if(p.realizedProxyPnlUsd>0)wins++;else if(p.realizedProxyPnlUsd<0)losses++}
 }
 const cash=round(initial-spent+proceeds);
 return {
  paperOnly:true,realOrders:false,executionVerified:false,
  startingBalanceUsd:initial,stakeUsd:stake,
  cashUsd:cash,availableCashUsd:cash,
  totalSpentOnEntriesUsd:round(spent),totalObservedExitProceedsUsd:round(proceeds),
  realizedProxyPnlUsd:round(realized),
  openCostBasisUsd:round(openCost),unresolvedCostBasisUsd:round(unresolvedCost),
  open,closed,unresolved,wins,losses,
  unpricedOpenPositions:unpricedOpen,
  markedOpenLiquidationProxyUsd:unpricedOpen?null:round(mark),
  estimatedEquityUsd:unpricedOpen?null:round(cash+mark),
  canEnter:cash+1e-7>=stake,
  slotsAffordable:Math.max(0,Math.floor((cash+1e-7)/stake)),
  reconciliationGapUsd:round(initial+realized-cash-openCost-unresolvedCost),
  note:'A virtual $1,000 paper cash ledger, $50 per 2.1 entry. EXIT_INTENT does not refund cash. UNRESOLVED positions retain their unpaid exposure. P&L is observed FDV proxy, not executable profit; estimated equity can be unavailable.'
 };
}
