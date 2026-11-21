// Update D: earliest CONFIRMED POTENTIAL_RUNNER research signal (not Entries).
// Completely independent ledger. We reuse the First Alert *exit* mechanics as
// a controlled timing baseline; never touch First Alert's own positions.
import {stepFirstAlert,firstAlertSummary,DEFAULT_FIRST_ALERT_RULES} from './first-alert.mjs';
import {summarizeExecutionCohort} from './execution.mjs';
export const DEFAULT_FIRST_RUNNER_RULES=Object.freeze({
 ...DEFAULT_FIRST_ALERT_RULES,enabled:true
});
const rounded=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export function stepFirstRunner(previous,x,r=DEFAULT_FIRST_RUNNER_RULES,{
 newRunner=false,runnerSignal=null
}={}){
 const firstSignal=newRunner&&runnerSignal?{
  at:runnerSignal.at,capUsd:runnerSignal.fdvUsd,
  setupType:'POTENTIAL_RUNNER'
 }:null;
 // The original engine only accepts a NEXT observed trade, never signal tick.
 const {position,events}=stepFirstAlert(previous,x,r,{
  newAlert:!!firstSignal,firstSignal
 });
 if(position){
  position.strategy='FIRST_RUNNER_SIGNAL';
  position.runnerSignalAt=position.alertAt;
  position.runnerSignalFdvUsd=position.alertFdvUsd;
 }
 return {position,events:events.map(e=>({
  ...e,type:'first_runner_trade',strategy:'FIRST_RUNNER_SIGNAL',
  runnerSignalAt:position?.alertAt??null,
  runnerSignalFdvUsd:position?.alertFdvUsd??null,
  note:e.action==='ALERT'?
   'First confirmed POTENTIAL_RUNNER transition; waits for a later distinct observed trade. Not a watchlist Entries alert.':
   e.note??null
 }))};
}
export function advanceFirstRunnerLedger(ledger,x,r=DEFAULT_FIRST_RUNNER_RULES,options={}){
 const prior=ledger.get(x.mint)||null;
 const {position,events}=stepFirstRunner(prior,x,r,options);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)ledger.set(x.mint,position);
 return {position,events,changed};
}
export function firstRunnerSummary(p){
 if(!p)return null;
 const summary=firstAlertSummary(p);
 return {
  ...summary,strategy:'FIRST_RUNNER_SIGNAL',
  runnerSignalAt:p.runnerSignalAt??p.alertAt,
  runnerSignalFdvUsd:p.runnerSignalFdvUsd??p.alertFdvUsd,
  // This comparison isolates entry timing. First sell / below-entry rules
  // are intentionally the same as First Alert, but use distinct positions.
  note:'Enters on NEXT observed trade after FIRST CONFIRMED POTENTIAL_RUNNER state. First-sell / below-entry exit is a controlled timing baseline; no actual trade is placed.'
 };
}
export function summarizeFirstRunner(positions,firstAlerts,enabled=true){
 const all=[...positions.values()],closed=all.filter(p=>p.status==='CLOSED');
 const paired=closed.filter(p=>firstAlerts.get(p.mint)?.status==='CLOSED');
 const sum=arr=>rounded(arr.reduce((n,p)=>n+(p.realizedProxyPnlUsd??0),0));
 const baseline=sum(paired.map(p=>firstAlerts.get(p.mint)));
 return {enabled,strategy:'FIRST_RUNNER_SIGNAL',
  total:all.length,pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  open:all.filter(p=>p.status==='OPEN').length,closed:closed.length,
  cancelled:all.filter(p=>p.status==='CANCELLED').length,
  unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  pendingExits:all.filter(p=>p.status==='OPEN'&&p.pendingExit).length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:sum(closed),
  executionQuality:summarizeExecutionCohort(all),
  pairedWithFirstAlert:paired.length,
  pairedRunnerPnlUsd:sum(paired),pairedFirstAlertPnlUsd:baseline,
  pairedDifferenceUsd:rounded(sum(paired)-baseline),
  note:'Independent early-runner signal timing experiment. Paired closed-token results have DIFFERENT entry observations; these are FDV proxy P&L, not verified fills.'
 };
}
