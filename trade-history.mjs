// Read-only complete saved-ledger trade history, independent of live UI token limits.
// A row is one paper position; individual observed exit legs are retained in detail.
import {STRATEGY_SPECS} from './strategy-lab.mjs';
import {summarizeExecution} from './execution.mjs';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const number=x=>finite(x)?x:null;
const TIME_FIELDS=['closedAt','lastExitAt','openedAt','signalAt','alertAt','runnerSignalAt'];
const date=p=>TIME_FIELDS.map(k=>p?.[k]).find(finite)??null;
const earliest=p=>[p.signalAt,p.alertAt,p.runnerSignalAt,p.openedAt,p.closedAt].find(finite)??null;
const labelFor=new Map(STRATEGY_SPECS.map(s=>[s.key,s.label]));
const statusSet=new Set(['ALL','OPEN','PENDING_ENTRY','WATCHING','CLOSED','CANCELLED','UNRESOLVED']);
export const HISTORY_STRATEGIES=Object.freeze(['all',...STRATEGY_SPECS.map(s=>s.key)]);
export function normalizeTradeHistoryQuery(query={}){
 const strategy=String(query.strategy??'all');
 if(!HISTORY_STRATEGIES.includes(strategy))throw new RangeError('Unknown strategy');
 const status=String(query.status??'ALL').toUpperCase();
 if(!statusSet.has(status))throw new RangeError('Unknown trade status');
 const page=Number(query.page??1),limit=Number(query.limit??50);
 if(!Number.isSafeInteger(page)||page<1||page>1000000||
    !Number.isSafeInteger(limit)||limit<1||limit>100)
  throw new RangeError('Invalid pagination: page 1–1000000, limit 1–100');
 const search=String(query.search??'').trim().toLowerCase();
 if(search.length>120)throw new RangeError('Search too long');
 return {strategy,status,page,limit,search};
}
export function tradeHistoryRow(key,p,token=null){
 const exits=Array.isArray(p.exits)?p.exits:[];
 const execution=summarizeExecution(p);
 const entryAt=number(p.openedAt);
 const exitDetails=exits.map((exit,index)=>({
  index:index+1,at:number(exit.at),observedFdvUsd:number(exit.observedFdvUsd),
  triggerFdvUsd:number(exit.triggerFdvUsd),
  fraction:number(exit.fraction),proxyPnlUsd:number(exit.proxyPnlUsd),
  proceedsUsd:number(exit.proceedsUsd),reason:exit.reason??null,
  triggerSequence:Number.isSafeInteger(exit.triggerSequence)?exit.triggerSequence:null,
  observedSequence:Number.isSafeInteger(exit.observedSequence)?exit.observedSequence:null,
  executionStatus:exit.execution?.status??null
 }));
 return {
  strategy:key,strategyLabel:labelFor.get(key)??key,
  mint:p.mint,name:token?.name??null,symbol:token?.symbol??null,
  status:p.status??'UNKNOWN',
  sentimentAtSignal:p.sentimentAtSignal??null,
  fundingMode:p.fundingMode??null,
  sniperMode:p.sniperMode??null,
  sniperEntryMinFdvUsd:p.sniperMode?number(p.ruleSnapshot?.sniperMinFdvUsd):null,
  sniperEntryMaxFdvUsd:p.sniperMode?number(p.ruleSnapshot?.sniperMaxFdvUsd):null,
  isAccountFunded:key==='firstAlert'&&p.fundingMode==='FIRST_ALERT_FUNDED_V1',
  route:p.route??p.setupType??null,entryMode:p.mode??null,
  alertSource:p.alertSource??null,
  earlyScoutAt:number(p.earlyScoutAt),
  earlyScoutFdvUsd:number(p.earlyScoutFdvUsd),
  earlyPromotedToBaseline:!!p.earlyPromotedToBaseline,
  entryEarlyEvidence:p.entryEarlyEvidence?{
   score:number(p.entryEarlyEvidence.score),
   evidence:p.entryEarlyEvidence.evidence
  }:null,
  earlyScreen:p.earlyScreen?{
   eligible:!!p.earlyScreen.eligible,
   failures:p.earlyScreen.failures??[],
   observedFdvUsd:number(p.earlyScreen.evidence?.fdvUsd),
   score:number(p.earlyScreen.score)
  }:null,
  rulesetVersion:p.rulesetVersion??null,
  continuationScreen:p.continuationScreen?{
   eligible:p.continuationScreen.eligible,
   failureReasons:p.continuationScreen.failureReasons,
   observedFdvUsd:number(p.continuationScreen.evidence?.fdvUsd),
   observedSequence:p.continuationScreen.evidence?.observedSequence??null,
   buySol3s:number(p.continuationScreen.evidence?.buySol3s),
   netSol3s:number(p.continuationScreen.evidence?.netSol3s),
   rawScore:number(p.continuationScreen.rawScore),
   adjustedScore:number(p.continuationScreen.adjustedScore)
  }:null,
  entryContinuationEvidence:p.entryContinuationEvidence?{
   rawScore:number(p.entryContinuationEvidence.rawScore),
   adjustedScore:number(p.entryContinuationEvidence.adjustedScore),
   evidence:p.entryContinuationEvidence.evidence
  }:null,
  signalAt:number(p.signalAt??p.alertAt??p.runnerSignalAt),
  openedAt:entryAt,closedAt:number(p.closedAt),
  lastAt:date(p),entryFdvUsd:number(p.entryFdvUsd),
  entrySequence:Number.isSafeInteger(p.entrySequence)?p.entrySequence:null,
  signalFdvUsd:number(p.signalFdvUsd??p.alertFdvUsd??p.runnerSignalFdvUsd),
  lastObservedFdvUsd:number(p.lastObservedFdvUsd),
  stakeUsd:number(p.stakeUsd),
  realizedProxyPnlUsd:number(p.realizedProxyPnlUsd),
  exitCount:exitDetails.length,
  exitFdvUsd:exitDetails.length?exitDetails.at(-1).observedFdvUsd:null,
  lastExitReason:p.lastExitReason??exitDetails.at(-1)?.reason??null,
  exitDetails,reason:p.reason??null,
  pendingExit:p.pendingExit?{
   reason:p.pendingExit.reason??null,
   triggerAt:number(p.pendingExit.triggerAt),
   triggerFdvUsd:number(p.pendingExit.triggerFdvUsd),
   triggerSequence:Number.isSafeInteger(p.pendingExit.triggerSequence)?
    p.pendingExit.triggerSequence:null,
   coverageGapAfterTrigger:!!p.pendingExit.coverageGapAfterTrigger
  }:null,
  monitoringInterrupted:!!p.monitoringInterruptedAt||!!p.monitoring?.interruptedAt,
  executionStatus:execution.status??'UNVERIFIED',
  modeledRealizedPnlUsd:number(execution.modeledRealizedPnlUsd),
  firstSeenAt:earliest(p)
 };
}
// maps are in-memory entire persisted ledgers, not the last 160 visible tokens.
// No cross-strategy arithmetic, and no deleted/reset backups are fabricated.
export function listTradeHistory(maps,{query={},tokens=new Map()}={}){
 const q=normalizeTradeHistoryQuery(query);
 const keys=q.strategy==='all'?HISTORY_STRATEGIES.slice(1):[q.strategy];
 const all=[];
 const byStrategy={};
 for(const key of HISTORY_STRATEGIES.slice(1)){
  const positions=maps[key] instanceof Map?maps[key]:new Map();
  byStrategy[key]={total:positions.size,
   open:0,pending:0,closed:0,cancelled:0,unresolved:0};
  for(const p of positions.values()){
   const bucket=byStrategy[key];
   if(p.status==='OPEN')bucket.open++;
   else if(p.status==='PENDING_ENTRY')bucket.pending++;
   else if(p.status==='WATCHING')bucket.pending++;
   else if(p.status==='CLOSED')bucket.closed++;
   else if(p.status==='CANCELLED')bucket.cancelled++;
   else if(p.status==='UNRESOLVED')bucket.unresolved++;
   if(!keys.includes(key)||q.status!=='ALL'&&p.status!==q.status)continue;
   const t=tokens.get(p.mint);
   if(q.search&&![p.mint,t?.name,t?.symbol,p.route,p.setupType]
    .some(x=>String(x??'').toLowerCase().includes(q.search)))continue;
   all.push(tradeHistoryRow(key,p,t));
  }
 }
 all.sort((a,b)=>(b.firstSeenAt??b.lastAt??0)-(a.firstSeenAt??a.lastAt??0)||
  (b.openedAt??0)-(a.openedAt??0)||
  a.mint.localeCompare(b.mint)||a.strategy.localeCompare(b.strategy));
 const total=all.length,start=(q.page-1)*q.limit;
 const rows=all.slice(start,start+q.limit);
 return {version:1,paperOnly:true,executionVerified:false,
  strategy:q.strategy,status:q.status,search:q.search,
  page:q.page,limit:q.limit,total,pages:Math.ceil(total/q.limit),
  byStrategy,rows,
  note:'Entire currently saved paper position ledgers, including unfilled and unresolved observations. One row per strategy position; exits are separate observed legs. FDV proxy only, never real fills.'};
}
const csvSafe=value=>{
 if(value===null||value===undefined)return '';
 const x=String(value);
 // Spreadsheet formula injection protection (including leading whitespace).
 const guarded=/^\s*[=+@\-]/.test(x)&&!/^\s*-?\d+(?:\.\d+)?$/.test(x)?"'"+x:x;
 return '"'+guarded.replaceAll('"','""')+'"';
};
export function tradeHistoryCsv(maps,{query={},tokens=new Map()}={}){
 const q=normalizeTradeHistoryQuery({...query,page:1,limit:100});
 const headers=['strategy','status','mint','token','leg','observed_at','observed_fdv_usd',
  'trigger_fdv_usd','fraction','exit_reason','leg_proxy_pnl_usd',
  'position_realized_proxy_pnl_usd','execution_status','observed_sequence',
  'entry_mode','ruleset_version','continuation_raw_score',
  'continuation_adjusted_score','continuation_screen_reasons',
  'alert_source','early_scout_fdv_usd','early_quality',
  'early_buy_sol_3s','early_net_sol_3s','early_screen_reasons',
  'funding_mode','first_alert_account_funded',
  'sniper_mode','sniper_entry_min_fdv_usd','sniper_entry_max_fdv_usd',
  'sentiment_signal_asof','sentiment_regime','sentiment_score',
  'sentiment_confidence','sentiment_direction','sentiment_tag_reasons'];
 const lines=[headers.map(csvSafe).join(',')];
 // Complete unpaginated export, not limited by dashboard page size.
 const all=listTradeHistory(maps,{query:{...q,page:1,limit:100},tokens});
 const keys=q.strategy==='all'?HISTORY_STRATEGIES.slice(1):[q.strategy];
 const rows=[];
 for(const key of keys){
  const positions=maps[key] instanceof Map?maps[key]:new Map();
  for(const p of positions.values()){
   if(q.status!=='ALL'&&p.status!==q.status)continue;
   const t=tokens.get(p.mint);
   if(q.search&&![p.mint,t?.name,t?.symbol,p.route,p.setupType]
    .some(x=>String(x??'').toLowerCase().includes(q.search)))continue;
   rows.push(tradeHistoryRow(key,p,t));
  }
 }
 rows.sort((a,b)=>(b.firstSeenAt??b.lastAt??0)-(a.firstSeenAt??a.lastAt??0)||
  a.mint.localeCompare(b.mint));
 const line=(r,leg,at,fdv,trigger,fraction,reason,pnl,status,seq)=>[
  r.strategy,r.status,r.mint,r.name??r.symbol,leg,at===null?'':new Date(at).toISOString(),
  fdv,trigger,fraction,reason,pnl,r.realizedProxyPnlUsd,status,seq,
  r.entryMode,r.rulesetVersion,
  r.entryContinuationEvidence?.rawScore??r.continuationScreen?.rawScore??null,
  r.entryContinuationEvidence?.adjustedScore??r.continuationScreen?.adjustedScore??null,
  (r.continuationScreen?.failureReasons??[]).join('|'),
  r.alertSource,r.earlyScoutFdvUsd,
  r.entryEarlyEvidence?.score??r.earlyScreen?.score??null,
  r.entryEarlyEvidence?.evidence?.buySol3s??null,
  r.entryEarlyEvidence?.evidence?.netSol3s??null,
  (r.earlyScreen?.failures??[]).join('|'),
  r.fundingMode,r.isAccountFunded,
  r.sniperMode,r.sniperEntryMinFdvUsd,r.sniperEntryMaxFdvUsd,
  r.sentimentAtSignal?.asOf??null,r.sentimentAtSignal?.regime??null,
  r.sentimentAtSignal?.score??null,r.sentimentAtSignal?.confidence??null,
  r.sentimentAtSignal?.direction??null,
  (r.sentimentAtSignal?.reasons??[]).join('|')
 ].map(csvSafe).join(',');
 for(const r of rows){
  lines.push(line(r,r.openedAt===null?'NO_ENTRY':'ENTRY',r.openedAt??r.signalAt,
   r.openedAt===null?r.signalFdvUsd:r.entryFdvUsd,null,null,null,null,
   r.executionStatus,r.entrySequence));
  for(const e of r.exitDetails)lines.push(line(r,'EXIT_'+e.index,e.at,
   e.observedFdvUsd,e.triggerFdvUsd,e.fraction,e.reason,e.proxyPnlUsd,
   e.executionStatus??r.executionStatus,e.observedSequence));
  if(r.pendingExit)lines.push(line(r,'EXIT_INTENT',r.pendingExit.triggerAt,
   null,r.pendingExit.triggerFdvUsd,null,r.pendingExit.reason,null,
   'NO_FILL',r.pendingExit.triggerSequence));
 }
 return lines.join('\r\n')+'\r\n';
}
