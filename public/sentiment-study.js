// Phase D/E research only: the read-only state drives these cards.
// Keep source events immutable. No trading controls or inferred backfills.
(function(root){
 'use strict';
 const doc=root.document;
 const byId=id=>doc?.getElementById(id);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const num=(x,d=0)=>finite(x)?x.toLocaleString('en-US',
  {maximumFractionDigits:d}):'—';
 const dollars=x=>finite(x)?(x<0?'−':'')+'$'+Math.abs(x).toLocaleString('en-US',
  {minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const percent=x=>finite(x)?num(x,1)+'%':'—';
 const spec=[
  {key:'firstAlert',label:'FIRST ALERT'},
  {key:'selectiveFirstAlert',label:'SELECTIVE 2.0'},
  {key:'selectiveV21',label:'SELECTIVE 2.1'}
 ];
 const regimes=['BULLISH','BEARISH','TRANSITION','UNKNOWN'];
 const element=(tag,cls,value)=>{
  const el=doc.createElement(tag);
  if(cls)el.className=cls;
  if(value!==undefined)el.textContent=String(value);
  return el;
 };
 const line=(left,right)=>{
  const row=element('div','sentiment-study-line');
  row.append(element('span',null,left),element('b',null,right));
  return row;
 };
 function renderCard(key,data){
  const article=element('article','sentiment-study-card');
  article.dataset.strategy=key;
  const header=element('div','sentiment-study-card-head');
  const group=element('div');
  group.append(element('h3',null,data?.label||spec.find(x=>x.key===key)?.label||key),
   element('span',null,num(data?.tagged)+' tagged · '+
    num(data?.legacyUntagged)+' older untagged'));
  const holdout=data?.walkForward?.validationStatus??'INSUFFICIENT_CLOSED_TRADES';
  const badge=element('span','sentiment-study-validation',
   holdout==='DESCRIPTIVE_HOLDOUT_ONLY'?'HOLDOUT AVAILABLE':'COLLECTING');
  header.append(group,badge);article.append(header);
  const overall=data?.overall||{};
  const metrics=element('div','sentiment-study-card-summary');
  metrics.append(line('CLOSED',num(overall.closed)),
   line('WIN RATE',percent(overall.winRatePct)),
   line('PROXY P&L',dollars(overall.realizedProxyPnlUsd)),
   line('AVG / STAKE',percent(overall.meanReturnOnStakePct)),
   line('MAX CLOSED DD',finite(overall.closedSequenceMaxDrawdownR)?
    num(overall.closedSequenceMaxDrawdownR,2)+'R':'—'));
  article.append(metrics);
  const cohort=element('div','sentiment-study-regimes');
  for(const regime of regimes){
   const b=data?.byRegime?.[regime]||{};
   const node=element('div','sentiment-study-regime');
   node.dataset.regime=regime;
   const h=element('div','sentiment-study-regime-head');
   h.append(element('strong',null,regime),
    element('small',null,num(b.signals)+' signals / '+num(b.closed)+' closed'));
   node.append(h);
   const numbers=element('div','sentiment-study-regime-metrics');
   const pnl=element('b','sentiment-study-pnl',dollars(b.realizedProxyPnlUsd));
   if(finite(b.realizedProxyPnlUsd))pnl.dataset.sign=
    b.realizedProxyPnlUsd>0?'positive':b.realizedProxyPnlUsd<0?'negative':'flat';
   numbers.append(pnl,element('span',null,percent(b.winRatePct)+' wins'),
    element('span',null,percent(b.meanReturnOnStakePct)+' / stake'));
   node.append(numbers);
   const runner=element('small','sentiment-study-runner',
    '2× observed runners: '+num(b.capturedRunners)+' / '+num(b.observedRunners)+
    ' · capture '+percent(b.observedRunnerCapturePct));
   node.append(runner);
   cohort.append(node);
  }
  article.append(cohort);
  const footer=element('p','sentiment-study-card-footer',
   '40% holdout: '+num(data?.walkForward?.validationClosed)+
   ' closed · '+(holdout==='DESCRIPTIVE_HOLDOUT_ONLY'?
    'descriptive only':'insufficient for conclusions'));
  article.append(footer);
  return article;
 }
 let last='';
 function render(state){
  if(!doc)return;
  const holder=byId('sentimentStudyCards');
  if(!holder||!state)return;
  const signature=JSON.stringify(state);
  if(signature===last)return;
  last=signature;
  const totals=state.totals||{};
  const coverage=byId('sentimentStudyCoverage');
  if(coverage)coverage.textContent=num(totals.tagged)+' new tagged positions · '+
   num(totals.knownRegime)+' with confirmed regimes · '+
   num(totals.legacy)+' historical untagged';
  const invalid=totals.invalid??0;
  const forward=spec.filter(s=>
   state.strategies?.[s.key]?.walkForward?.validationStatus===
   'DESCRIPTIVE_HOLDOUT_ONLY').length;
  const status=byId('sentimentStudyValidation');
  if(status)status.textContent=invalid?
   num(invalid)+' invalid tags · see API audit':
   forward===3?'Holdout sample available for all three · descriptive only':
    forward+' / 3 strategies with sufficient holdout observations';
  holder.replaceChildren(...spec.map(s=>
   renderCard(s.key,state.strategies?.[s.key])));
 }
 root.MemeSentimentStudy=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
