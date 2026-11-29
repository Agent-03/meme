// DR.6 independent paper and forward-model lab. No trading controls.
(function(root){
 'use strict';
 const doc=root.document;
 const $=id=>doc?.getElementById(id);
 const finite=n=>typeof n==='number'&&Number.isFinite(n);
 const number=n=>finite(n)?n.toLocaleString('en-US'):'—';
 const money=n=>finite(n)?'$'+n.toLocaleString('en-US',
  {minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const ratio=n=>finite(n)?n.toFixed(1)+'%':'—';
 const date=n=>finite(n)?new Date(n).toLocaleString():'—';
 const el=(tag,cls,t)=>{
  const node=doc.createElement(tag);if(cls)node.className=cls;
  if(t!==undefined)node.textContent=String(t);
  return node;
 };
 const models=[
  ['FLOW_RECLAIM','FLOW RECLAIM'],['RETEST_BOUNCE','RETEST BOUNCE'],
  ['CONTINUATION_BREAK','CONTINUATION']
 ];
 let last='';
 function accountCard(model,label,data){
  const acc=el('article','dip-paper-account');
  const top=el('div','dip-paper-account-head');
  top.append(el('strong',null,label),el('small',null,'HYPOTHETICAL ONLY'));
  const cash=el('div','dip-paper-balance');
  cash.append(el('strong',null,money(data?.cashUsd)),
   el('small',null,'AVAILABLE MODEL CASH / $1,000 START'));
  const stats=el('div','dip-paper-mini');
  for(const [key,value]of [
   ['OPEN',data?.currentOpen],['CLOSED',data?.closed],
   ['UNRESOLVED',data?.currentUnresolved],
   ['BLOCKED',data?.blocked]]){
   const x=el('span',null,key+' '+number(value));stats.append(x);
  }
  const result=el('div','dip-paper-model-pnl');
  result.append(el('span',null,'CLOSED MODEL NET '+
   money(data?.modeledClosedNetUsd)),
   el('span',null,'STRESS '+
   money(data?.modeledClosedStressNetUsd)));
  acc.append(top,cash,stats,result);return acc;
 }
 function positionRow(p){
  const row=el('div','dip-paper-position');
  row.dataset.status=p.status||'UNKNOWN';
  const id=el('div','dip-paper-pos-id');
  id.append(el('strong',null,(p.model||'').replaceAll('_',' ')),
   el('small',null,(p.mint||'').slice(0,12)+'…'));
  const details=el('div','dip-paper-pos-details');
  details.append(el('b',null,p.status||'UNKNOWN'),
   el('small',null,money(p.stakeUsd)+' STAKE · '+date(p.entryAt)));
  const pnl=el('div','dip-paper-pos-pnl');
  pnl.append(el('strong',null,
   p.status==='CLOSED'?money(p.modeledNetUsd):'NOT REALIZED'),
   el('small',null,p.status==='CLOSED'?'MODEL ONLY / STRESS '+
    money(p.stressNetUsd):p.terminalReason||
    'NO VERIFIED EXIT QUOTE'));
  row.append(id,details,pnl);return row;
 }
 function researchRow(m){
  const row=el('div','dip-research-row');
  row.dataset.model=m.model||'UNKNOWN';
  row.append(
   el('strong',null,(m.model||'').replaceAll('_',' ')),
   el('span',null,number(m.closed)+' COMPLETED MODEL CLOSES'),
   el('span',null,'MEAN '+money(m.meanNetUsd)),
   el('span',null,'STRESS '+money(m.meanStressNetUsd)),
   el('span',null,'95% STRESS LOWER '+
    money(m.bootstrapStressMean?.lower95Usd)),
   el('small',null,
    number(m.blocked)+' BLOCKED · '+number(m.unresolved)+
    ' UNRESOLVED · DD '+ratio(m.maxModeledDrawdownPct)));
  return row;
 }
 function validationRow(model,name,v){
  const row=el('div','dip-forward-row');
  row.dataset.status=v?.status||'UNKNOWN';
  const label=el('div','dip-forward-label');
  label.append(el('strong',null,name),
   el('small',null,v?.status?.replaceAll('_',' ')||'UNAVAILABLE'));
  const figures=el('div','dip-forward-values');
  figures.append(el('span',null,number(v?.acceptedClosed)+' CLOSED'),
   el('span',null,number(v?.distinctUtcDays)+' DAYS'),
   el('span',null,ratio(v?.modeledEntryCoveragePct)+' MODELED COVERAGE'));
  const gates=el('div','dip-forward-gate-list');
  const failed=Object.entries(v?.gates||{}).filter(([,val])=>val!==true)
   .map(([key])=>key.replaceAll(/([A-Z])/g,' $1').trim()).slice(0,4);
  gates.append(el('small',null,failed.length?
   'OPEN GATES: '+failed.join(' · '):
   'All research gates satisfied; REAL TRADING STILL NOT APPROVED'));
  row.append(label,figures,gates);return row;
 }
 function survivalCard(x){
  const row=el('article','dip-survival-card');
  row.dataset.status=x.status||'UNKNOWN';
  row.append(el('strong',null,(x.model||'UNKNOWN').replaceAll('_',' ')));
  const status=el('small','dip-survival-status',
   (x.status||'NO EVIDENCE').replaceAll('_',' '));
  row.append(status);
  const numbers=el('div','dip-survival-numbers');
  for(const [k,v]of [
   ['CANDIDATES',number(x.attemptedModelCandidates)],
   ['MODELED EXITS',number(x.modeledCompleted)],
   ['UNRESOLVED',number(x.unresolved)],
   ['STRESS NET',money(x.modeledClosedStressNetUsd)],
   ['WRITEOFF SCENARIO',money(x.pessimisticWriteoffScenarioUsd)],
   ['DAILY STRESS 95% LOW',money(x.dailyStressResampling?.lower95UsdPerDay)]
  ]){
   const item=el('span',null,k+' · '+v);numbers.append(item);
  }
  row.append(numbers);
  const missing=Object.entries(x.survivalGates||{})
   .filter(([,v])=>v!==true)
   .map(([k])=>k.replaceAll(/([A-Z])/g,' $1').trim());
  row.append(el('small','dip-survival-failed',
   'UNMET: '+(missing.slice(0,4).join(' · ')||'None')+
   (missing.length>4?' · +'+(missing.length-4)+' more':'')));
  return row;
 }
 function render(state){
  if(!doc||!$('dipStrategyLabPanel')||!state)return;
  const paper=state.dipPaper||{},research=state.dipResearch||{},
   forward=state.dipForward||{},survival=state.profitabilitySurvival||{};
  const metrics=paper.metrics||{};
  for(const [id,v]of Object.entries({
   dipPaperEntries:metrics.modeledEntries,
   dipPaperClosed:metrics.modeledClosed,
   dipPaperBlocked:metrics.blocked,
   dipPaperUnresolved:metrics.unresolved
  })){const node=$(id);if(node)node.textContent=number(v)}
  const registration=$('dipForwardRegistration');
  if(registration)registration.textContent=forward.lockedAt?
   'FORWARD REGISTRATION '+date(forward.lockedAt)+
   ' · LOCK '+(forward.configHash||'').slice(0,12)+
   (forward.quarantinedReason?
    ' · QUARANTINED: '+forward.quarantinedReason:
    ' · NO REAL TRADE APPROVAL'):
   'FORWARD VALIDATION NOT REGISTERED';
  const caveat=$('dipStrategyCaveat');
  if(caveat)caveat.textContent=
   [paper.storageWarning,forward.storageWarning].filter(Boolean).join(' · ')||
   'MODEL ONLY: hypothetical $50 pool-impact entries, partial targets and exits. '+
   'No verified buy or sell fills. Missing pool evidence blocks an entry or '+
   'leaves an exit unresolved. Bootstrap results exclude those cases. '+
   'Forward qualification never authorizes real-money trading.';
  const accounts=$('dipPaperAccountGrid'),positions=$('dipPaperPositions'),
   comparison=$('dipStrategyResearchRows'),validation=$('dipForwardGates');
  if(!accounts||!positions||!comparison||!validation)return;
  const signature=JSON.stringify({
   accounts:paper.accounts,positions:paper.positions?.slice(0,12),
   research:research.models,forward:forward.models,
   survival:survival.models,survivalProblems:survival.problems
  });
  if(signature===last)return;
  last=signature;
  accounts.replaceChildren(...models.map(([id,label])=>
   accountCard(id,label,paper.accounts?.[id])));
  const pos=(paper.positions||[]).slice(0,12);
  positions.replaceChildren(...(pos.length?pos.map(positionRow):
   [el('p','dip-strategy-empty','No modeled positions yet. Unverified quote evidence creates no fill.')]));
  comparison.replaceChildren(...models.map(([m])=>
   researchRow((research.models||[]).find(x=>x.model===m)||{model:m})));
  validation.replaceChildren(...models.map(([id,label])=>
   validationRow(id,label,forward.models?.[id])));
  const survivalRows=$('dipSurvivalRows'),survivalStatus=$('dipSurvivalStatus');
  if(survivalRows)survivalRows.replaceChildren(...models.map(([id])=>
   survivalCard((survival.models||[]).find(x=>x.model===id)||{model:id})));
  if(survivalStatus)survivalStatus.textContent=
   'NO REAL ORDERS · VERIFIED ROUND TRIPS: 0 · '+
   (survival.problems||['Profitability not qualified']).join(' · ');
 }
 root.MemeDipStrategyLab=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
