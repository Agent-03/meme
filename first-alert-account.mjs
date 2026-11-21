// First Alert's own paper-funded balance. Never mix with 2.1 or retroactively
// consume funds for historical unfunded First Alert comparison entries.
//
// Reconstructed solely from the durable First Alert position ledger: OPEN
// spends $50; a distinct future observed EXIT proxy credits proceeds.
// An exit intent is not a fill, and an UNRESOLVED position ties up cash.
// Actual tokens, venue liquidity, transaction inclusion and execution prices
// are NOT verified. The separate pool-impact diagnostics are model-only.
import {v21PaperAccount} from './selective-v21-account.mjs';
import {summarizeExecution} from './execution.mjs';

export const FIRST_ALERT_FUNDED_MODE='FIRST_ALERT_FUNDED_V1';
export const DEFAULT_FIRST_ALERT_ACCOUNT_RULES=Object.freeze({
 enabled:true,startingCashUsd:1000,stakeUsd:50
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export function firstAlertPaperAccount(positions=new Map(),rules=DEFAULT_FIRST_ALERT_ACCOUNT_RULES){
 const all=positions instanceof Map?[...positions.values()]:Array.isArray(positions)?positions:[];
 const funded=all.filter(p=>p?.fundingMode===FIRST_ALERT_FUNDED_MODE);
 const legacy=all.length-funded.length;
 const account=v21PaperAccount(funded,{
  startingCashUsd:rules.startingCashUsd,stakeUsd:rules.stakeUsd
 });
 const completed=funded.filter(p=>p.status==='CLOSED');
 const poolModeled=completed.map(p=>summarizeExecution(p)).filter(q=>q.status==='MODEL_ONLY');
 const unverified=completed.length-poolModeled.length;
 const modeledPnl=round(poolModeled.reduce((n,p)=>n+(p.modeledRealizedPnlUsd??0),0));
 const stressPnl=round(poolModeled.reduce((n,p)=>n+(p.stressRealizedPnlUsd??0),0));
 const flaggedTiny=completed.reduce((n,p)=>n+(summarizeExecution(p)?.tinyReferenceExitCount??0),0);
 const unsettled=funded.filter(p=>p.status==='OPEN'&&p.pendingExit).length;
 return {
  ...account,
  enabled:rules.enabled!==false,strategy:'FIRST_ALERT',fundingMode:FIRST_ALERT_FUNDED_MODE,
  fundedPositions:funded.length,legacyUnfundedPositions:legacy,
  pendingEntries:funded.filter(p=>p.status==='PENDING_ENTRY').length,
  cancelledUnfunded:funded.filter(p=>p.reason==='INSUFFICIENT_FIRST_ALERT_ACCOUNT_CASH').length,
  pendingExitIntents:unsettled,
  execution:{paperOnly:true,verifiedFills:0,modeledClosed:poolModeled.length,
   unverifiedClosed:unverified,modelOnlySubsetPnlUsd:modeledPnl,
   stressOnlySubsetPnlUsd:stressPnl,
   tinyReferenceExitCount:flaggedTiny,
   riskNote:'Pool impact is modeled only for independently verified same-trade canonical reserve snapshots; unverified positions cannot support a reliable realized trading P&L.'},
  equityStatus:account.estimatedEquityUsd===null?'UNKNOWN_WITH_UNPRICED_POSITIONS':'FDV_PROXY_UNVERIFIED',
  cashStatus:'INDICATIVE_OBSERVED_FDV_SIMULATION',
  canEnter:rules.enabled!==false&&account.canEnter,
  note:'Independent $1,000 virtual First Alert cash account; exactly $50 per new funded entry. Historical trades are excluded, not retroactively funded. Cash is a conditional paper proxy, not spendable USD or verified execution. Entry/exit use future distinct trade observations with assumed fees/slippage; exits may be unfillable, gaps unresolved, and equity unreliable. Optional pool impact and stress are modeled-only and never substituted for verified receipts.'
 };
}
