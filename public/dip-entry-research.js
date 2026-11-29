// DR.4 read-only three-cohort experiment UI; no trading controls.
(function(root){
 'use strict';
 const doc=root.document;
 const $=id=>doc?.getElementById(id);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const count=x=>finite(x)?x.toLocaleString('en-US'):'—';
 const fdv=x=>finite(x)?'$'+x.toLocaleString('en-US',
  {maximumFractionDigits:0}):'—';
 const pct=x=>finite(x)?x.toFixed(1)+'%':'—';
 const stamp=x=>finite(x)?new Date(x).toLocaleTimeString():'—';
 const node=(tag,cls,value)=>{
  const n=doc.createElement(tag);if(cls)n.className=cls;
  if(value!==undefined)n.textContent=String(value);
  return n;
 };
 const models=[
  ['FLOW_RECLAIM','FLOW'],
  ['RETEST_BOUNCE','RETEST'],
  ['CONTINUATION_BREAK','CONTINUATION']
 ];
 let last='';
 function groupRow(g,now){
  const row=node('article','dip-entry-row');
  row.dataset.status=g.status||'UNKNOWN';
  row.dataset.risk=g.riskAtReclaim?.classification||'UNVERIFIED';
  const id=node('div','dip-entry-identity');
  const link=node('a',null,g.mint?.slice(0,12)+'…');
  link.href='/api/dip-entry-research?mint='+encodeURIComponent(g.mint||'');
  link.title=g.mint||'';
  id.append(link,node('small',null,
   (g.structuralScreen||'UNKNOWN').replaceAll('_',' ')+' · '+
   (g.depthPct==null?'UNKNOWN':pct(g.depthPct))+' DEPTH'));
  const value=node('div','dip-entry-valuation');
  value.append(node('strong',null,fdv(g.reclaimFdvUsd)),
   node('small',null,'RECLAIM PRICE · '+stamp(g.at)));
  const cohort=node('div','dip-entry-models');
  for(const [key,label] of models){
   const m=g.models?.[key];
   const status=m?.status||'UNKNOWN';
   const tag=node('span','dip-entry-model',
    label+' · '+status.replaceAll('_',' '));
   tag.dataset.status=status;
   cohort.append(tag);
  }
  const risk=node('div','dip-entry-risk');
  const riskStatus=g.riskAtReclaim?.classification||'UNVERIFIED';
  risk.append(node('strong',null,riskStatus.replaceAll('_',' ')),
   node('small',null,(g.riskAtReclaim?.riskFlags||[]).length?
    g.riskAtReclaim.riskFlags.slice(0,2).join(' · ').replaceAll('_',' '):
    'OWNERSHIP / EXECUTABLE EXIT NOT VERIFIED'));
  const source=node('small','dip-entry-age',
   g.status==='ACTIVE'&&finite(g.lastAt)&&now-g.lastAt>30000?
    'STALE OBSERVATIONS · no live model confirmation':
    (g.status||'UNKNOWN')+' · SEGMENT '+count(g.sourceSegment));
  row.append(id,value,cohort,risk,source);
  return row;
 }
 function eventRow(e){
  const row=node('div','dip-entry-event');
  row.dataset.type=e.type||'UNKNOWN';
  const label=e.type==='dip_entry_research_proposed'?'RECLAIM RESEARCH CAPTURED':
   e.type==='dip_entry_retest_touched'?'RETEST ZONE OBSERVED':
   e.type==='dip_entry_model_observed'?'MODEL STRUCTURE OBSERVED':
   e.type==='dip_entry_group_closed'?'RESEARCH EPISODE CLOSED':
   (e.type||'UNKNOWN').replaceAll('_',' ');
  const first=node('span',null,label);
  const details=node('small',null,(e.model||e.reason||e.structuralScreen||'')+
   ' · '+fdv(e.observedFdvUsd??e.reclaimFdvUsd)+' · '+stamp(e.at));
  const risk=node('small',null,
   'RISK AT EVENT: '+(e.riskAtObservation?.classification||'UNVERIFIED'));
  row.append(first,details,risk);return row;
 }
 function render(data){
  if(!doc||!$('dipEntryResearchPanel')||!data)return;
  const c=data.counts||{},modelsCount=c.modelsObserved||{};
  for(const [id,value] of Object.entries({
   dipEntryCandidates:c.proposed,
   dipEntryQualified:c.withinStructureRange,
   dipEntryHazards:c.withCriticalRiskAtReclaim,
   dipEntryUnknown:c.incompleteRiskAtReclaim,
   dipEntryFlowCount:modelsCount.FLOW_RECLAIM,
   dipEntryRetestCount:modelsCount.RETEST_BOUNCE,
   dipEntryContinuationCount:modelsCount.CONTINUATION_BREAK
  })){
   const target=$(id);if(target)target.textContent=count(value);
  }
  const warning=$('dipEntryResearchWarning');
  if(warning)warning.textContent=data.storageWarning?
   'DR.4 RESEARCH DISABLED · '+data.storageWarning+
   ' · Previous evidence preserved.':
   'OBSERVATION-ONLY · Each model is compared from later covered receipts. '+
   'No trade approval, paper fill, validated profitability, verified token safety '+
   'or guaranteed sell route. Risk UNKNOWN always remains unverified.';
  const holder=$('dipEntryResearchGroups');
  const eventHolder=$('dipEntryResearchEvents');
  if(!holder||!eventHolder)return;
  const groups=Array.isArray(data.groups)?data.groups.slice(0,12):[];
  const events=Array.isArray(data.recentEvents)?
   data.recentEvents.slice(-10).reverse():[];
  const signature=JSON.stringify({groups,events});
  if(signature===last)return;
  last=signature;
  holder.replaceChildren(...(groups.length?groups.map(g=>groupRow(g,data.at)):
   [node('p','dip-entry-empty',
    'Waiting for new covered DR.3 reclaim events. Earlier history will not be relabeled.')]));
  eventHolder.replaceChildren(...(events.length?events.map(eventRow):
   [node('p','dip-entry-empty','No model confirmations recorded yet.')]));
 }
 root.MemeDipEntryResearch=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
