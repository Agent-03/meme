// Update F: independent read-only strategy cohort analytics.
// All reported gains are simulated FDV-based proxies, not executable P&L.
import {summarizeExecution} from './execution.mjs';
export const STRATEGY_SPECS=Object.freeze([
 {key:'primary',label:'PRIMARY PAPER'},
 {key:'shadow',label:'MOMENTUM SHADOW',baseline:'primary',sameEntry:true},
 {key:'firstAlert',label:'FIRST ALERT'},
 {key:'selectiveFirstAlert',label:'SELECTIVE FIRST ALERT',baseline:'firstAlert',sameEntry:false},
 {key:'runnerHold',label:'RUNNER HOLD',baseline:'firstAlert',sameEntry:true},
 {key:'firstRunner',label:'FIRST RUNNER',baseline:'firstAlert',sameEntry:false},
 {key:'earlyCap',label:'EARLY CAP SNIPER'},
 {key:'selectiveV21',label:'SELECTIVE FIRST ALERT 2.1',baseline:'firstAlert',sameEntry:false}
]);
const safe=x=>typeof x==='number'&&Number.isFinite(x);
const money=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
const date=p=>safe(p.closedAt)?p.closedAt:safe(p.exits?.at(-1)?.at)?p.exits.at(-1).at:null;
const eligiblePair=(a,b,sameEntry)=>{
 if(a?.status!=='CLOSED'||b?.status!=='CLOSED'||
  !safe(a.realizedProxyPnlUsd)||!safe(b.realizedProxyPnlUsd)||
  !safe(a.entryFdvUsd)||!safe(b.entryFdvUsd))return false;
 if(sameEntry)return safe(a.entrySequence)&&safe(b.entrySequence)&&
  a.entrySequence===b.entrySequence&&a.entryFdvUsd===b.entryFdvUsd;
 return true;
};
function metrics(entries){
 const closed=entries.filter(p=>p?.status==='CLOSED'&&safe(p.realizedProxyPnlUsd));
 const sorted=[...closed].sort((a,b)=>(date(a)??Infinity)-(date(b)??Infinity)||
  String(a.mint).localeCompare(String(b.mint)));
 const total=money(sorted.reduce((n,p)=>n+p.realizedProxyPnlUsd,0));
 const wins=sorted.filter(p=>p.realizedProxyPnlUsd>0),
  losses=sorted.filter(p=>p.realizedProxyPnlUsd<0),
  breakeven=sorted.length-wins.length-losses.length;
 const avg=arr=>arr.length?money(arr.reduce((n,p)=>n+p.realizedProxyPnlUsd,0)/arr.length):null;
 let equity=0,peak=0,maxDrawdown=0;
 for(const p of sorted){equity+=p.realizedProxyPnlUsd;peak=Math.max(peak,equity);
  maxDrawdown=Math.max(maxDrawdown,peak-equity)}
 const durations=closed.map(p=>safe(p.openedAt)&&date(p)!==null&&date(p)>=p.openedAt?
  date(p)-p.openedAt:null).filter(safe).sort((a,b)=>a-b);
 const median=durations.length?durations.length%2?durations[(durations.length-1)/2]:
  (durations[durations.length/2-1]+durations[durations.length/2])/2:null;
 const quality=closed.map(p=>({p,e:summarizeExecution(p)}));
 return {
  total:entries.length,open:entries.filter(p=>p.status==='OPEN').length,
  pending:entries.filter(p=>p.status==='PENDING_ENTRY').length,
  cancelled:entries.filter(p=>p.status==='CANCELLED').length,
  watching:entries.filter(p=>p.status==='WATCHING').length,
  unresolved:entries.filter(p=>p.status==='UNRESOLVED').length,
  closed:closed.length,wins:wins.length,losses:losses.length,breakeven,
  winRatePct:closed.length?money(100*wins.length/closed.length):null,
  totalClosedProxyPnlUsd:total,averageWinUsd:avg(wins),averageLossUsd:avg(losses),
  closedTradeSequenceDrawdownUsd:money(maxDrawdown),
  medianHoldMs:median,medianHoldCoverage:durations.length,
  modeledClosed:quality.filter(x=>x.e.status==='MODEL_ONLY').length,
  unverifiedClosed:quality.filter(x=>x.e.status==='UNVERIFIED').length,
  legacyClosed:quality.filter(x=>x.e.status==='LEGACY_UNASSESSED').length,
  tinyReferenceExitObservations:quality.reduce((n,x)=>n+x.e.tinyReferenceExitCount,0),
  modeledSubsetPnlUsd:money(quality.reduce((n,x)=>n+
   (x.e.status==='MODEL_ONLY'?(x.e.modeledRealizedPnlUsd??0):0),0)),
  stressSubsetPnlUsd:money(quality.reduce((n,x)=>n+
   (x.e.status==='MODEL_ONLY'?(x.e.stressRealizedPnlUsd??0):0),0)),
  caveat:'Drawdown covers cumulative CLOSED proxy exits in close order only; ignores open positions, intratrade risk and gaps. MODELED subset excludes all non-modeled closed trades.'
 };
}
export function buildStrategyLab({primary=new Map(),shadow=new Map(),firstAlert=new Map(),
 selectiveFirstAlert=new Map(),runnerHold=new Map(),firstRunner=new Map(),earlyCap=new Map(),selectiveV21=new Map()}={}){
 const maps={primary,shadow,firstAlert,selectiveFirstAlert,runnerHold,firstRunner,earlyCap,selectiveV21};
 const rows=STRATEGY_SPECS.map(spec=>{
  const positions=[...maps[spec.key].values()];
  const summary=metrics(positions);
  const base=spec.baseline?maps[spec.baseline]:null;
  const paired=base?positions.filter(p=>eligiblePair(p,base.get(p.mint),spec.sameEntry)):[];
  const pairedBase=paired.map(p=>base.get(p.mint));
  const candidate=paired.reduce((n,p)=>n+p.realizedProxyPnlUsd,0);
  const baseline=pairedBase.reduce((n,p)=>n+p.realizedProxyPnlUsd,0);
  return {key:spec.key,label:spec.label,...summary,
   matchedPair:!base?null:{
    baseline:spec.baseline,closedPairs:paired.length,
    candidateProxyPnlUsd:money(candidate),baselineProxyPnlUsd:money(baseline),
    differenceUsd:money(candidate-baseline),sameEntryRequired:!!spec.sameEntry,
    caveat:spec.sameEntry?
     'Exactly matching token, entry sequence and FDV; exit strategies differ. Closed/closed only; no survivorship claims.':
     'Same token but DIFFERENT entry observations; closing cohorts only, not equal-exposure or execution-controlled returns.'
   }};
 });
 return {version:1,paperOnly:true,executionVerified:false,rows,
  methodology:'Independent strategy ledgers; only CLOSED positions contribute to realized FDV proxy results; no summing across separate counterfactual balances.',
  limitations:['No real orders, executions or wallet returns.',
   'Modeled pool proceeds are hypothetical; unverified and legacy exits are omitted from modeled subset, never treated as zero profitable or filled.',
   'Matched cohorts exclude tokens where either strategy remains open or unresolved.',
   'Closed-exit drawdown excludes open trade risk and gaps.',
   'Historical records before strategy deployment are not backfilled.']};
}
