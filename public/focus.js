// Minimal, read-only client for the DIP RECLAIM research family.
'use strict';
const $=id=>document.getElementById(id);
const el=(tag,cls,txt)=>{
 const node=document.createElement(tag);
 if(cls)node.className=cls;
 if(txt!==undefined)node.textContent=String(txt);
 return node;
};
const fmt=x=>Number.isFinite(x)?x.toLocaleString('en-US'):'—';
const money=x=>Number.isFinite(x)?'$'+x.toLocaleString('en-US',
 {minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const fdv=x=>!Number.isFinite(x)?'—':x>=1e6?
 '$'+(x/1e6).toFixed(2)+'M':x>=1000?'$'+(x/1000).toFixed(1)+'K':money(x);
const percent=x=>Number.isFinite(x)?x.toFixed(1)+'%':'—';
const age=ms=>!Number.isFinite(ms)?'—':ms<60000?
 Math.round(ms/1000)+'s':Math.round(ms/60000)+'m';
const upper=x=>String(x||'UNKNOWN').replaceAll('_',' ');
const models={FLOW_RECLAIM:'Flow reclaim',RETEST_BOUNCE:'Retest bounce',
 CONTINUATION_BREAK:'Continuation break'};
let current=null,filter='all',selected=null,inflight=false,rerun=false,down=false;
let pipelineSearch='',pipelineSelected=null;
const activeStage=new Set(['IMPULSE_OBSERVED','PULLBACK_OBSERVED',
 'STABILIZING_PRICE','RECLAIM_FLOW_OBSERVED']);
function stageText(s){
 if(s==='RECLAIM_FLOW_OBSERVED')return 'RECLAIM';
 if(s==='STABILIZING_PRICE')return 'STABILIZING';
 if(s==='PULLBACK_OBSERVED')return 'PULLBACK';
 if(s==='IMPULSE_OBSERVED')return 'IMPULSE';
 if(s==='COLLAPSE_RISK')return 'COLLAPSE RISK';
 return upper(s);
}
function set(id,value){const node=$(id);if(node)node.textContent=value}
function statusText(s){
 if(s==='RESEARCH_ONLY_NOT_EXECUTABLE')return 'MODEL GATES ONLY';
 if(s==='NEGATIVE_MODELED_STRESS')return 'NEGATIVE STRESS';
 if(s==='AUDIT_FAILED')return 'AUDIT FAILED';
 return 'NOT VALIDATED';
}
function renderPipeline(data){
 const pipeline=data.pipeline||{};
 set('pipelineTotal',fmt(pipeline.totalLaunches)+' total launches');
 set('pipelineLaunchCount',fmt(pipeline.totalLaunches));
 set('pipelineSubscriptionCount',fmt(pipeline.activeSubscriptions));
 set('pipelineEntryCount',fmt(pipeline.researchEntriesTotal));
 const rows=[
  {element:'pipelineLaunches',items:pipeline.launches||[],
   empty:'Waiting for detected launches.',type:'launch'},
  {element:'pipelineSubscriptions',items:pipeline.subscriptions||[],
   empty:'No active trade subscriptions.',type:'subscription'},
  {element:'pipelineEntries',items:pipeline.entries||[],
   empty:'No DIP reclaim hypotheses observed yet.',type:'entry'}
 ];
 for(const {element,items,empty,type} of rows){
  const visible=items.filter(t=>
   !pipelineSearch||[t.name||'',t.symbol||'',t.mint||'']
    .join(' ').toLowerCase().includes(pipelineSearch));
  const dest=$(element),fragment=document.createDocumentFragment();
  for(const t of visible){
   const rowKey=type+'|'+t.mint;
   const row=el('button','pipeline-token'+
    (pipelineSelected===rowKey?' selected':''));row.type='button';
   row.setAttribute('aria-label','Inspect '+(t.symbol||t.mint));
   const left=el('div','pipeline-identity');
   const symbol=type==='entry'?
    (data.candidates||[]).find(x=>x.mint===t.mint)?.symbol:
    t.symbol;
   left.append(el('strong',null,symbol||t.mint.slice(0,9)),
    el('small',null,type==='entry'?'DIP '+upper(t.status):
     t.name||t.mint.slice(0,12)));
   const right=el('div','pipeline-info');
   right.append(el('strong',null,fdv(t.observedFdvUsd)));
   const text=type==='entry'?
    (t.modelEvidence?.length?
     t.modelEvidence.map(x=>models[x]||upper(x)).join(' / '):
     'RECLAIM OBSERVED · MODEL PENDING'):
    type==='subscription'?t.confirmed?'TRACKING':
     t.requested?'REQUESTED':'OBSERVING':
    stageText(t.stage);
   right.append(el('small',null,text));
   row.append(left,right);
   row.addEventListener('click',()=>{
    pipelineSelected=pipelineSelected===rowKey?null:rowKey;
    renderPipeline(data);
   });
   fragment.append(row);
  }
  if(!visible.length)fragment.append(el('p','empty',
   pipelineSearch?'No matching tokens.':empty));
  dest.replaceChildren(fragment);
 }
 const detail=$('pipelineDetail');
 const [lane,...mintParts]=String(pipelineSelected||'').split('|');
 const mint=mintParts.join('|');
 const list=lane==='entry'?pipeline.entries:lane==='subscription'?
  pipeline.subscriptions:lane==='launch'?pipeline.launches:[];
 const picked=(list||[]).find(x=>x.mint===mint);
 if(!picked){detail.hidden=true;detail.replaceChildren();return}
 detail.hidden=false;
 const top=el('div','pipeline-inspect-head');
 top.append(el('strong',null,
  (picked.symbol||picked.name||'TOKEN')+' · '+picked.mint),
  el('small',null,stageText(picked.stage||picked.status)));
 const details=el('div','pipeline-inspect-metrics');
 const flow=picked.fiveSecond||null;
 for(const [label,value]of [
  ['OBSERVED FDV',fdv(picked.observedFdvUsd)],
  ['5S BUYS',flow?fmt(flow.buys):'—'],
  ['5S SELLS',flow?fmt(flow.sells):'—'],
  ['5S BUY SOL',flow?fmt(flow.buySol):'—'],
  ['5S SELL SOL',flow?fmt(flow.sellSol):'—'],
  ['COVERAGE GAPS',fmt(picked.coverageGaps)]
 ]){
  const item=el('span',null,label);item.append(el('b',null,value));
  details.append(item);
 }
 const note=el('p',null,'Live observed feed sample only. A market-cap print is not an executable trade price.');
 detail.replaceChildren(top,details,note);
}
function renderCandidates(data){
 const all=Array.isArray(data.candidates)?data.candidates:[];
 const shown=all.filter(x=>filter==='eligible'?x.eligible:
  filter==='setups'?activeStage.has(x.stage):true);
 const body=$('candidateRows');
 const fragment=document.createDocumentFragment();
 for(const t of shown){
  const row=el('button','candidate-row'+(selected===t.mint?' selected':''));
  row.type='button';
  row.setAttribute('aria-label',t.symbol+' '+stageText(t.stage));
  const identity=el('span','candidate-name');
  identity.append(el('strong',null,t.symbol||t.name||'UNKNOWN'),
   el('small',null,t.name||t.mint.slice(0,12)));
  const price=el('span','candidate-fdv');
  price.append(document.createTextNode(fdv(t.fdvUsd)),
   el('small',null,Number.isFinite(t.coveredAt)?
   'Observed '+age(data.at-t.coveredAt)+' ago':'No current quote'));
  const stage=el('span','candidate-stage');
  stage.append(el('b',null,stageText(t.stage)));
  const risk=t.risk||'UNKNOWN';
  const riskBadge=el('small',risk==='HIGH_RISK'?'risk-high':
   risk==='UNKNOWN'||risk==='INCOMPLETE'?'risk-unknown':'',
   risk==='HIGH_RISK'?'HIGH RISK':risk==='INCOMPLETE'?
   'RISK INCOMPLETE':upper(risk));
  stage.append(riskBadge);
  row.append(identity,price,stage);
  row.addEventListener('click',()=>{
   selected=selected===t.mint?null:t.mint;renderCandidates(data);
  });
  fragment.append(row);
 }
 if(!shown.length)fragment.append(el('p','empty',
  'No covered DIP RECLAIM candidates in this view yet.'));
 body.replaceChildren(fragment);
 const details=$('candidateDetail'),picked=all.find(x=>x.mint===selected);
 if(!picked){details.hidden=true;details.replaceChildren();return}
 details.hidden=false;
 const h=el('h3',null,(picked.symbol||'TOKEN')+' · '+picked.mint);
 const g=el('div','detail-grid');
 for(const [key,val]of [
  ['FDV',fdv(picked.fdvUsd)],['Peak',fdv(picked.peakFdvUsd)],
  ['Drawdown',percent(picked.drawdownPct)],
  ['Recovery',percent(picked.recoveryPct)],
  ['Gaps',fmt(picked.coverageGaps)],
  ['Feed coverage',upper(picked.coverageStatus)]
 ]){
  const item=el('span',null,key);item.append(el('b',null,val));g.append(item);
 }
 const note=el('p',null,
  'Rug risk: '+upper(picked.risk)+'. No verified executable sell route. '+
  'This is an observation, not a trade recommendation.');
 details.replaceChildren(h,g,note);
}
function renderModels(data){
 const rows=Array.isArray(data.models)?data.models:[];
 const frag=document.createDocumentFragment();
 for(const m of rows){
  const card=el('article','model-row');
  const head=el('div','model-top');
  head.append(el('strong',null,models[m.model]||upper(m.model)),
   el('small',null,statusText(m.status)));
  const metrics=el('div','model-kpis');
  for(const [label,value,special]of [
   ['MODELED CLOSES',fmt(m.completed),''],
   ['STRESS NET',money(m.stressNetUsd),'pnl'],
   ['WITH WRITEOFF',money(m.writeoffScenarioUsd),'pnl']
  ]){
   const cell=el('div');cell.append(el('span',null,label));
   const n=el('b',null,value);
   if(special==='pnl'&&Number.isFinite(label==='STRESS NET'?
    m.stressNetUsd:m.writeoffScenarioUsd)){
    const v=label==='STRESS NET'?m.stressNetUsd:m.writeoffScenarioUsd;
    n.className=v<0?'negative':v>0?'positive':'';
   }
   cell.append(n);metrics.append(cell);
  }
  const line=el('div','model-note',
   fmt(m.attempts)+' observed attempts · '+
   fmt(m.blocked)+' blocked · '+fmt(m.unresolved)+
   ' unresolved · '+(m.failedGates?.length||0)+' unmet gates');
  card.append(head,metrics,line);frag.append(card);
 }
 if(!rows.length)frag.append(el('p','empty','No model evidence yet.'));
 $('modelRows').replaceChildren(frag);
}
function render(data){
 current=data;
 set('mode',data.mode==='SYNTHETIC_DEMO'?'SYNTHETIC DEMO':'RESEARCH ONLY');
 const connected=!down&&data.feed?.status==='HEALTHY';
 const status=$('connection');status.dataset.health=down?'DISCONNECTED':data.feed?.status||'UNKNOWN';
 status.replaceChildren(el('i'),document.createTextNode(
  down?' OFFLINE':connected?' FEED HEALTHY':' '+upper(data.feed?.status)));
 set('countObserved',fmt(data.counters?.observedHighCap));
 set('countEligible',fmt(data.counters?.eligibleHighCap));
 set('countSetups',fmt(data.counters?.activeSetups));
 set('countEntries',fmt(data.counters?.modeledEntries));
 set('countUnresolved',fmt(data.counters?.unresolved));
 set('verifiedTrades','0');
 set('qualification','NOT VALIDATED');
 set('feedStatus',down?'OFFLINE':upper(data.feed?.status));
 set('feedSlots',fmt(data.feed?.tracking)+' / '+fmt(data.feed?.capacity));
 set('fxStatus',data.fx?.fresh?
  fdv(data.fx.solUsd)+' · fresh':'STALE / UNKNOWN');
 set('journalStatus',data.mode==='SYNTHETIC_DEMO'?'DEMO ONLY':
  data.journal?.healthy&&!data.journal?.hasKnownGaps?'RECORDING':'CHECK REQUIRED');
 set('lastRefresh',Number.isFinite(data.at)?
  'LAST CHECK '+new Date(data.at).toLocaleTimeString():'—');
 const issues=[];
 if(data.feed?.status!=='HEALTHY')issues.push('Feed: '+upper(data.feed?.status));
 if(!data.fx?.fresh)issues.push('SOL/USD conversion stale or unavailable');
 if(data.mode!=='SYNTHETIC_DEMO'&&(!data.journal?.healthy||data.journal?.hasKnownGaps))
  issues.push('Journal integrity not verified');
 if(data.evidence?.forwardQuarantine)
  issues.push('Forward validation quarantined: '+data.evidence.forwardQuarantine);
 for(const x of data.evidence?.storageWarnings||[])issues.push(x);
 const problem=issues.length?issues.join(' · '):
  'Feed and local accounting checks appear healthy; execution and profitability remain unverified.';
 set('systemWarning',problem.slice(0,620));
 renderPipeline(data);renderCandidates(data);renderModels(data);
}
async function refresh(){
 if(inflight){rerun=true;return}
 inflight=true;
 try{
  const response=await fetch('/api/focus',{cache:'no-store'});
  if(!response.ok)throw Error('HTTP '+response.status);
  const data=await response.json();
  down=false;render(data);
 }catch(error){
  down=true;
  if(current)render(current);
  else set('systemWarning','Focused dashboard API unavailable: '+String(error.message).slice(0,100));
 }finally{
  inflight=false;if(rerun){rerun=false;void refresh()}
 }
}
document.querySelectorAll('[data-filter]').forEach(btn=>{
 btn.addEventListener('click',()=>{
  filter=btn.dataset.filter;
  for(const b of document.querySelectorAll('[data-filter]')){
   const active=b===btn;b.classList.toggle('active',active);
   b.setAttribute('aria-pressed',String(active));
  }
  if(current)renderCandidates(current);
 });
});
$('pipelineSearch').addEventListener('input',event=>{
 pipelineSearch=event.target.value.toLowerCase().trim();
 if(current)renderPipeline(current);
});
const stream=new EventSource('/api/events');
let debounce=null;
stream.onmessage=()=>{
 if(debounce)return;
 debounce=setTimeout(()=>{debounce=null;void refresh()},350);
};
stream.onerror=()=>{down=true;if(current)render(current)};
setInterval(()=>{void refresh()},5000);
void refresh();
