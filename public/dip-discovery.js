// DR.1 observer-only high-cap discovery. No order or wallet actions.
// Render into an existing collapsible dashboard panel, no forced scrolling.
(function(root){
 'use strict';
 const doc=root.document;
 const $=id=>doc?.getElementById(id);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const count=x=>finite(x)?x.toLocaleString('en-US'):'—';
 const dollar=x=>finite(x)?'$'+x.toLocaleString('en-US',
  {maximumFractionDigits:0}):'—';
 const timestamp=x=>finite(x)?new Date(x).toLocaleTimeString():'—';
 const node=(tag,cls,text)=>{
  const el=doc.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=String(text);
  return el;
 };
 let signature='';
 function render(data){
  if(!doc||!$('dipDiscoveryPanel'))return;
  if(!data)return;
  const counts=data.counts||{},crossings=counts.crossings||{};
  for(const [id,value]of Object.entries({
   dipObserved:counts.observedHighCap,dipEligible:counts.eligible,
   dipStreams:data.subscription?.selected,dipGaps:counts.interruptions,
   dip15:crossings['15000'],dip30:crossings['30000'],
   dip60:crossings['60000'],dip100:crossings['100000']
  })){
   const el=$(id);if(el)el.textContent=count(value);
  }
  const warning=$('dipDiscoveryWarning');
  if(warning)warning.textContent=data.storageWarning?
   'DISCOVERY DISABLED — '+data.storageWarning+' · Saved research data preserved.':
   data.recovery?.incomplete?
    'Journal tail coverage incomplete. No missing price or milestone observations are inferred.':
    'RESEARCH ONLY · Unverified holder ownership, authorities and exit liquidity. '+
    'First seen above a threshold is not a verified crossing. No paper entries or trading controls.';
  const holder=$('dipDiscoveryList');
  if(!holder)return;
  const rows=Array.isArray(data.tokens)?data.tokens.slice(0,12):[];
  const next=JSON.stringify(rows);
  if(next===signature)return;
  signature=next;
  if(!rows.length){
   holder.replaceChildren(node('p','dip-empty',
    'Waiting for confirmed, FX-valid observations at $15K+…'));
   return;
  }
  holder.replaceChildren(...rows.map(t=>{
   const row=node('div','dip-token-row');
   row.dataset.coverage=t.coverageStatus||'UNKNOWN';
   row.dataset.eligible=t.eligible?'true':'false';
   const name=node('div','dip-token-name');
   name.append(node('strong',null,t.name||t.mint?.slice(0,12)||'UNKNOWN'),
    node('small',null,(t.symbol||'—')+' · '+(t.mint?.slice(0,7)||'')+'…'));
   const price=node('div','dip-token-price');
   price.append(node('strong',null,dollar(t.lastObservedFdvUsd)),
    node('small',null,t.latestBand?.replaceAll('_','–')||'UNKNOWN'));
   const move=node('div','dip-token-move');
   move.append(node('strong',null,finite(t.segmentDrawdownPct)?
    '−'+t.segmentDrawdownPct.toFixed(1)+'%':'—'),
    node('small',null,'DIP FROM SEGMENT HIGH'));
   const coverage=node('div','dip-token-coverage');
   const badge=node('span','dip-coverage-badge',
    t.eligible&&t.coverageStatus==='CONFIRMED'?'COVERED / RESEARCH':
    t.eligible?'RECOVERY / RECHECK':
    t.coverageStatus==='CONFIRMED'?'COVERED':'UNVERIFIED / STALE');
   const levelCount=Object.values(t.crossings||{}).filter(Boolean).length;
   coverage.append(badge,node('small',null,
    levelCount+' verified crossings · '+count(t.coverageGaps)+' gaps · '+
    timestamp(t.lastCoveredAt)));
   row.append(name,price,move,coverage);
   return row;
  }));
 }
 root.MemeDipDiscovery=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
