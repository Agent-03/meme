// DR.3 compact research-only price structure matrix.
// Never interprets a price rebound or stage as a buy/sell instruction.
(function(root){
 'use strict';
 const doc=root.document;
 const $=id=>doc?.getElementById(id);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const count=x=>finite(x)?x.toLocaleString('en-US'):'—';
 const dollars=x=>finite(x)?'$'+x.toLocaleString('en-US',
  {maximumFractionDigits:0}):'—';
 const percentage=x=>finite(x)?x.toFixed(1)+'%':'—';
 const time=x=>finite(x)?new Date(x).toLocaleTimeString():'—';
 const node=(name,cls,value)=>{
  const n=doc.createElement(name);
  if(cls)n.className=cls;
  if(value!==undefined)n.textContent=String(value);
  return n;
 };
 const names={
  OBSERVING:'WATCHING PRICE',IMPULSE_OBSERVED:'IMPULSE',
  PULLBACK_OBSERVED:'PULLBACK',
  STABILIZING_PRICE:'PRICE STABILIZING',
  RECLAIM_FLOW_OBSERVED:'FLOW RECLAIM OBSERVED',
  COLLAPSE_RISK:'COLLAPSE RISK',INTERRUPTED:'COVERAGE INTERRUPTED'
 };
 const eventNames={
  dip_impulse_observed:'PRICE IMPULSE',
  dip_pullback_observed:'PULLBACK STARTED',
  dip_depth_observed:'DIP DEPTH REACHED',
  dip_price_stabilization_observed:'PRICE STABILIZATION',
  dip_reclaim_observed:'BUY FLOW RECLAIM OBSERVED',
  dip_reclaim_later_invalidated:'RECLAIM INVALIDATED',
  dip_collapse_risk_observed:'EXTREME DECLINE OBSERVED',
  dip_episode_closed:'EPISODE CLOSED',
  dip_price_segment_interrupted:'PRICE COVERAGE INTERRUPTED'
 };
 let last='';
 function tokenRow(t){
  const row=node('article','dip-pattern-row');
  row.dataset.stage=t.evidenceFresh===false?'STALE_OBSERVATION':
   (t.stage||'OBSERVING');
  const identity=node('div','dip-pattern-name');
  const addr=node('a',null,t.name||t.symbol||t.mint?.slice(0,12)||'UNKNOWN');
  addr.href='/api/dip-structure?mint='+encodeURIComponent(t.mint||'');
  addr.title=t.mint||'';
  identity.append(addr,node('small',null,
   (t.symbol||'')+' · '+(t.mint?.slice(0,7)||'')+'…'));
  const price=node('div','dip-pattern-value');
  price.append(node('strong',null,dollars(t.lastFdvUsd)),
   node('small',null,'OBSERVED FDV'));
  const impulse=node('div','dip-pattern-value');
  impulse.append(node('strong',null,dollars(t.impulseHighFdvUsd)),
   node('small',null,'SEGMENT PEAK'));
  const ep=t.activeEpisode;
  const depth=node('div','dip-pattern-value');
  depth.append(node('strong',null,ep?percentage(ep.maxDepthPct):'—'),
   node('small',null,ep?'DEPTH / '+percentage(ep.reboundPct)+' BOUNCE':
    'NO ACTIVE DIP'));
  const state=node('div','dip-pattern-status');
  state.append(node('b',null,t.evidenceFresh===false?
   'STALE / SOURCE UNKNOWN':(names[t.stage]||'UNKNOWN')),
   node('small',null,'SEGMENT '+count(t.sourceSegment)+
    ' · '+time(t.lastAt)));
  row.append(identity,price,impulse,depth,state);
  return row;
 }
 function eventRow(x){
  const row=node('div','dip-pattern-event');
  row.dataset.event=x.type||'UNKNOWN';
  const name=node('div','dip-pattern-event-name');
  name.append(node('strong',null,eventNames[x.type]||x.type||'UNKNOWN'),
   node('small',null,x.mint?.slice(0,8)+'… · '+time(x.at)));
  const details=node('div','dip-pattern-event-detail');
  const value=finite(x.thresholdPct)?
   percentage(x.thresholdPct)+' depth':
   finite(x.reboundPct)?percentage(x.reboundPct)+' rebound':
   finite(x.advancePct)?percentage(x.advancePct)+' impulse':
   finite(x.depthPct)?percentage(x.depthPct)+' decline':
   x.outcome||x.reason||'Observed only';
  details.append(node('span',null,value),
   node('small',null,'RUG AS-OF: '+(x.riskAsOf?.status||'INCOMPLETE')));
  row.append(name,details);
  return row;
 }
 function render(data){
  if(!doc||!$('dipStructurePanel')||!data)return;
  const c=data.counts||{},depth=c.depthObservations||{};
  for(const [id,value]of Object.entries({
   dipStructureImpulses:c.impulses,dipStructureEpisodes:c.episodes,
   dipStructureReclaims:c.reclaims,dipStructureCollapses:c.collapses,
   dipDepth10:depth['10'],dipDepth15:depth['15'],
   dipDepth20:depth['20'],dipDepth30:depth['30']
  })){const target=$(id);if(target)target.textContent=count(value);}
  const coverage=$('dipStructureCoverage');
  if(coverage)coverage.textContent=
   count(c.coveredObservations)+' covered prices · '+
   count(c.interruptions)+' interrupted price sequences';
  const warning=$('dipStructureWarning');
  if(warning)warning.textContent=data.storageWarning?
   'DR.3 DISABLED — '+data.storageWarning+
   ' · Existing checkpoint not overwritten.':
   'RESEARCH ONLY · Received price structure, not future-confirmed pivots. '+
   'Flow reclaims do not prove seller exhaustion, rug safety, executable exits or profitability. '+
   'All Dip Reclaim entries remain DISABLED.';
  const holder=$('dipStructureRecords'),events=$('dipStructureEvents');
  if(!holder||!events)return;
  const tokens=(data.tokens||[]).slice(0,12);
  const recent=(data.recentEvents||[]).slice(-10).reverse();
  const signature=JSON.stringify({tokens,recent});
  if(last===signature)return;
  last=signature;
  holder.replaceChildren(...(tokens.length?
   tokens.map(tokenRow):
   [node('p','dip-pattern-empty','No covered price impulses have qualified yet.')]));
  events.replaceChildren(...(recent.length?
   recent.map(eventRow):
   [node('p','dip-pattern-empty','No forward-observed pattern transitions yet.')]));
 }
 root.MemeDipStructure=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
