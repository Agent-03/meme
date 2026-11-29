// MEME RADAR / DIP RECLAIM — real observed market visuals, no order controls.
'use strict';
const $=id=>document.getElementById(id);
const el=(tag,cls,value)=>{
 const node=document.createElement(tag);
 if(cls)node.className=cls;
 if(value!==undefined)node.textContent=String(value);
 return node;
};
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const fmt=(v,d=0)=>finite(v)?v.toLocaleString('en-US',{maximumFractionDigits:d}):'—';
const money=v=>finite(v)?'$'+v.toLocaleString('en-US',
 {minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const fdv=v=>!finite(v)?'—':v>=1000000?
 '$'+(v/1000000).toFixed(2)+'M':v>=1000?
 '$'+(v/1000).toFixed(1)+'K':money(v);
const signed=v=>finite(v)?(v>0?'+':'')+v.toFixed(1)+'%':'—';
const age=ms=>!finite(ms)||ms<0?'—':ms<1000?'now':
 ms<60000?Math.floor(ms/1000)+'s':
 ms<3600000?Math.floor(ms/60000)+'m':Math.floor(ms/3600000)+'h';
const upper=x=>String(x||'UNKNOWN').replaceAll('_',' ');
const abbreviate=x=>String(x||'?').trim().slice(0,2).toUpperCase()||'??';
const models={FLOW_RECLAIM:'Flow reclaim',RETEST_BOUNCE:'Retest bounce',
 CONTINUATION_BREAK:'Continuation break'};
const activeStage=new Set(['IMPULSE_OBSERVED','PULLBACK_OBSERVED',
 'STABILIZING_PRICE','RECLAIM_FLOW_OBSERVED']);
let current=null,filter='all',selected=null,inflight=false,rerun=false,down=false;
let pipelineSearch='',pipelineSelected=null,lastRefresh=0;
function stageText(s){
 const labels={RECLAIM_FLOW_OBSERVED:'RECLAIM',STABILIZING_PRICE:'STABILIZING',
  PULLBACK_OBSERVED:'PULLBACK',IMPULSE_OBSERVED:'IMPULSE',
  COLLAPSE_RISK:'COLLAPSE RISK',NOT_OBSERVED:'NO STRUCTURE'};
 return labels[s]||upper(s);
}
function set(id,value,flash=false){
 const node=$(id);if(!node)return;
 const next=String(value);
 if(node.textContent===next)return;
 const existing=node.textContent;
 node.textContent=next;
 if(flash&&existing&&existing!=='—'){
  node.classList.remove('value-update');
  void node.offsetWidth;
  node.classList.add('value-update');
 }
}
function safeImage(url){
 try{
  if(typeof url!=='string'||url.length>900)return null;
  const u=new URL(url);
  if(u.protocol!=='https:'||u.username||u.password)return null;
  const host=u.hostname.toLowerCase();
  if(['localhost','127.0.0.1','::1'].includes(host)||host.endsWith('.local')||
     host.startsWith('[')||/^(?:10|127|0|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\./.test(host))return null;
  return u.href;
 }catch{return null}
}
function avatar(token,size='normal'){
 const wrap=el('span','coin-avatar coin-'+size);
 const fallback=el('span','avatar-fallback',abbreviate(token.symbol||token.name));
 wrap.append(fallback);
 const src=safeImage(token.imageUrl);
 wrap.dataset.src=src||'';
 wrap.dataset.symbol=String(token.symbol||token.name||'');
 if(src){
  const img=document.createElement('img');
  img.alt='';
  img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
  img.src=src;
  img.addEventListener('error',()=>img.remove(),{once:true});
  wrap.append(img);
 }
 return wrap;
}
function formatSol(x){
 if(!finite(x))return '—';
 return fmt(x,x<1?3:2)+' SOL';
}
function stateChip(label,variant){
 return el('span','state-chip '+variant,label);
}
function priceDirection(node,value){
 node.classList.toggle('positive',finite(value)&&value>0);
 node.classList.toggle('negative',finite(value)&&value<0);
}
function statusText(s){
 const labels={RESEARCH_ONLY_NOT_EXECUTABLE:'MODEL GATES ONLY',
  NEGATIVE_MODELED_STRESS:'NEGATIVE STRESS',
  AUDIT_FAILED:'AUDIT FAILED',INSUFFICIENT_EVIDENCE:'INSUFFICIENT DATA'};
 return labels[s]||'NOT VALIDATED';
}
function ratio(flow){
 if(!flow||!flow.volumeComplete||!finite(flow.buySol)||
    !finite(flow.sellSol))return null;
 const total=flow.buySol+flow.sellSol;
 return total>0?100*flow.buySol/total:null;
}
function flowMeter(flow){
 const root=el('span','volume-meter');
 root.append(el('span','volume-meter-buy'));
 setMeter(root,flow);
 return root;
}
function setMeter(root,flow){
 const n=root.querySelector('.volume-meter-buy');
 const value=ratio(flow);
 n.style.width=finite(value)?value.toFixed(1)+'%':'0%';
 root.classList.toggle('is-unavailable',!finite(value));
 root.title=finite(value)?'Buy SOL share '+value.toFixed(1)+'% of observed 5s SOL flow':
  '5s SOL volume is incomplete or absent';
}
function trace(points,key='capSol',compact=true){
 const root=document.createElementNS('http://www.w3.org/2000/svg','svg');
 root.setAttribute('viewBox',compact?'0 0 120 34':'0 0 480 118');
 root.setAttribute('preserveAspectRatio','none');
 root.classList.add(compact?'sparkline':'price-chart');
 root.setAttribute('aria-hidden','true');
 const path=document.createElementNS('http://www.w3.org/2000/svg','polyline');
 path.setAttribute('fill','none');
 path.setAttribute('stroke-width',compact?'2':'2.6');
 path.setAttribute('vector-effect','non-scaling-stroke');
 path.setAttribute('stroke-linejoin','round');
 path.setAttribute('stroke-linecap','round');
 root.append(path);
 updateTrace(root,points,key,compact);
 return root;
}
function updateTrace(svg,points,key='capSol',compact=true){
 const list=(Array.isArray(points)?points:[])
  .filter(p=>finite(p?.[key])&&p[key]>0&&finite(p?.at)).slice(-36);
 const path=svg.querySelector('polyline');
 if(list.length<2){
  path.setAttribute('points','');
  svg.classList.add('no-history');
  svg.setAttribute('aria-label','Insufficient observed valuation history');
  return;
 }
 svg.classList.remove('no-history');
 const first=list[0].at,last=list.at(-1).at;
 const min=Math.min(...list.map(x=>x[key]));
 const max=Math.max(...list.map(x=>x[key]));
 const w=compact?120:480,h=compact?34:118,range=Math.max(max-min,max*0.001);
 const p=list.map((x,i)=>{
  const xx=(last>first?(x.at-first)/(last-first):i/(list.length-1))*(w-6)+3;
  const yy=h-4-(x[key]-min)/range*(h-8);
  return xx.toFixed(1)+','+yy.toFixed(1);
 }).join(' ');
 if(path.getAttribute('points')!==p){
  const wasDrawn=!!path.getAttribute('points');
  path.setAttribute('points',p);
  if(wasDrawn){
   svg.classList.remove('trace-tick');
   void svg.getBoundingClientRect();
   svg.classList.add('trace-tick');
  }
 }
 svg.dataset.trend=list.at(-1)[key]>=list[0][key]?'up':'down';
 svg.setAttribute('aria-label','Observed valuation path across '+list.length+' samples');
}
function setCoinAvatar(root,t){
 if(!root.firstElementChild){
  root.append(avatar(t));
  return;
 }
 const existing=root.firstElementChild;
 const prev=existing.dataset.src||'';
 const next=safeImage(t.imageUrl)||'';
 if(prev===next&&existing.dataset.symbol===String(t.symbol||t.name||''))return;
 const replacement=avatar(t);
 replacement.dataset.src=next;
 replacement.dataset.symbol=String(t.symbol||t.name||'');
 root.replaceChildren(replacement);
}
function ensureRow(dest,key,kind){
 const selector=[...dest.children].find(node=>node.dataset.key===key);
 if(selector)return selector;
 const row=el('button',kind+' row-new');
 row.type='button';row.dataset.key=key;
 return row;
}
function reconcile(dest,items,keyFn,createOrUpdate,empty){
 let index=0;
 for(const item of items){
  const key=keyFn(item);
  let row=[...dest.children].find(x=>x.dataset.key===key);
  const isNew=!row;
  if(isNew){
   row=createOrUpdate(item,null,true,key);
   row.dataset.key=key;
  }else{
   createOrUpdate(item,row,false,key);
  }
  const at=dest.children[index]||null;
  if(row!==at)dest.insertBefore(row,at);
  index++;
 }
 while(dest.children.length>index)dest.lastElementChild.remove();
 if(!items.length){
  const blank=el('p','empty',empty);
  dest.replaceChildren(blank);
 }
}
function pipelineRow(t,row,first,rowKey,type,data){
 const symbol=t.symbol||data.candidates?.find(x=>x.mint===t.mint)?.symbol||t.mint?.slice(0,7)||'TOKEN';
 const copy={...t,symbol};
 if(first){
  row=el('button','pipeline-token row-new');row.type='button';
  row.dataset.key=rowKey;
  const top=el('div','pipeline-token-top');
  const badge=el('span','avatar-mount');
  const name=el('div','pipeline-identity');
  name.append(el('strong','coin-symbol'),el('small','coin-name'));
  const quote=el('div','pipeline-info');
  quote.append(el('strong','coin-fdv'),el('small','coin-change'));
  top.append(badge,name,quote);
  const bottom=el('div','pipeline-token-bottom');
  bottom.append(el('span','state-chip pipeline-badge'),
   el('span','pipeline-trades'),
   el('span','pipeline-volume'));
  const flowbar=flowMeter(t.fiveSecond);
  flowbar.classList.add('pipeline-flow');
  const trend=trace(t.pricePath||[],type==='entry'?'fdvUsd':'capSol',true);
  trend.classList.add('pipeline-trace');
  bottom.append(flowbar,trend);
  row.append(top,bottom);
  row.addEventListener('click',()=>{
   pipelineSelected=pipelineSelected===rowKey?null:rowKey;
   if(current)renderPipeline(current);
  });
 }
 row.classList.toggle('selected',pipelineSelected===rowKey);
 row.setAttribute('aria-label','Inspect '+symbol+' observed stats');
 setCoinAvatar(row.querySelector('.avatar-mount'),copy);
 row.querySelector('.coin-symbol').textContent=symbol;
 // Keep display metadata stable when a token has not returned a name yet.
 row.querySelector('.coin-name').textContent=t.name||
  (type==='entry'?'DIP setup':'Token '+String(t.mint||'').slice(0,9));
 row.querySelector('.coin-fdv').textContent=fdv(t.observedFdvUsd);
 const ch=t.thirtySecond?.capChangePct;
 const delta=row.querySelector('.coin-change');
 delta.textContent=finite(ch)?signed(ch)+' / 30s':'No 30s trend';
 priceDirection(delta,ch);
 const badge=row.querySelector('.pipeline-badge');
 badge.textContent=type==='entry'?t.status==='ACTIVE'?'RECLAIM SETUP':
  upper(t.status):type==='subscription'?
  t.confirmed?'LIVE STREAM':t.requested?'REQUESTED':'OBSERVING':stageText(t.stage);
 badge.className='state-chip pipeline-badge '+(type==='entry'?'chip-reclaim':
  type==='subscription'&&t.confirmed?'chip-live':
  t.stage==='REJECTED'?'chip-risk':'chip-neutral');
 const flow=t.fiveSecond;
 row.querySelector('.pipeline-trades').textContent=flow?
  'B '+fmt(flow.buys)+' / S '+fmt(flow.sells):
  (type==='entry'?(t.modelEvidence||[]).length+' models observed':'No flow');
 row.querySelector('.pipeline-volume').textContent=flow&&flow.volumeComplete?
  (formatSol(flow.buySol)+' buy'):'Flow unverified';
 setMeter(row.querySelector('.pipeline-flow'),flow);
 updateTrace(row.querySelector('.pipeline-trace'),t.pricePath||[],
  type==='entry'?'fdvUsd':'capSol');
 return row;
}
function renderPipeline(data){
 const p=data.pipeline||{};
 set('pipelineTotal',fmt(p.totalLaunches)+' launches observed');
 set('pipelineLaunchCount',fmt(p.totalLaunches));
 set('pipelineSubscriptionCount',fmt(p.activeSubscriptions));
 set('pipelineEntryCount',fmt(p.researchEntriesTotal));
 for(const [type,id,items,empty] of [
  ['launch','pipelineLaunches',p.launches||[],'Waiting for new launch events.'],
  ['subscription','pipelineSubscriptions',p.subscriptions||[],
   'No tracked tokens. Checking provider connection…'],
  ['entry','pipelineEntries',p.entries||[],
   'No observed DIP entry hypotheses yet.']
 ]){
  const shown=items.filter(t=>!pipelineSearch||
   [t.name||'',t.symbol||'',t.mint||'']
    .join(' ').toLowerCase().includes(pipelineSearch));
  reconcile($(id),shown,t=>type+'|'+t.mint,
   (t,row,isNew,key)=>pipelineRow(t,row,isNew,key,type,data),
   pipelineSearch?'No matching tokens.':empty);
 }
 const [lane,...mintPart]=String(pipelineSelected||'').split('|');
 const list=lane==='launch'?p.launches:lane==='subscription'?
  p.subscriptions:lane==='entry'?p.entries:[];
 const picked=(list||[]).find(t=>t.mint===mintPart.join('|'));
 const detail=$('pipelineDetail');
 if(!picked){detail.hidden=true;detail.replaceChildren();return}
 detail.hidden=false;
 const head=el('div','inspect-head');
 head.append(avatar(picked,'lg'));
 const summary=el('div','inspect-title');
 summary.append(el('strong',null,picked.symbol||picked.name||'TOKEN'),
  el('small',null,picked.name||picked.mint));
 head.append(summary,stateChip(stageText(picked.stage||picked.status),'chip-neutral'));
 const chart=trace(picked.pricePath||[],
  lane==='entry'?'fdvUsd':'capSol',false);
 chart.setAttribute('role','img');chart.setAttribute('aria-hidden','false');
 const stats=el('div','inspect-stats');
 for(const [label,value]of [
  ['OBSERVED FDV',fdv(picked.observedFdvUsd)],
  ['OBSERVED PEAK',fdv(picked.peakObservedFdvUsd)],
  ['5S BUYS',fmt(picked.fiveSecond?.buys)],
  ['5S SELLS',fmt(picked.fiveSecond?.sells)],
  ['5S BUY SOL',formatSol(picked.fiveSecond?.buySol)],
  ['5S SELL SOL',formatSol(picked.fiveSecond?.sellSol)],
  ['5S BUYERS',fmt(picked.fiveSecond?.buyers)],
  ['30S FDV CHANGE',signed(picked.thirtySecond?.capChangePct)],
  ['COVERAGE GAPS',fmt(picked.coverageGaps)]
 ]){
  const box=el('div','inspect-stat');
  box.append(el('span',null,label),el('strong',null,value));stats.append(box);
 }
 const plot=el('div','inspector-chart');
 plot.append(el('span',null,'Observed cap path (not an order-book chart)'),chart);
 const body=el('div','inspect-content');body.append(stats,plot);
 const note=el('p','inspector-note',
  'Received provider observations only. Market cap and price trend are not executable quotes.');
 detail.replaceChildren(head,body,note);
}
function candidateRow(t,row,first,now){
 if(first){
  row=el('button','candidate-row row-new');row.type='button';
  row.dataset.key=t.mint;
  const identity=el('span','candidate-name token-name-with-image');
  identity.append(el('span','avatar-mount'),el('span','name-stack'));
  const price=el('span','candidate-fdv');
  price.append(el('strong','price-text'),el('small','price-subline'),
   trace(t.pricePath||[],'fdvUsd',true));
  const flow=el('span','candidate-flow');
  flow.append(el('span','buy-sell-label'),el('span','buy-sell-volume'),
   flowMeter(t.fiveSecond));
  const stage=el('span','candidate-stage');
  stage.append(el('b','stage-label'),el('small','risk-label'));
  row.append(identity,price,flow,stage);
  row.addEventListener('click',()=>{
   selected=selected===t.mint?null:t.mint;
   if(current)renderCandidates(current);
  });
 }
 row.classList.toggle('selected',selected===t.mint);
 row.setAttribute('aria-label','Inspect '+(t.symbol||t.name||'token')+' DIP research');
 setCoinAvatar(row.querySelector('.avatar-mount'),t);
 const name=row.querySelector('.name-stack');
 if(!name.firstElementChild)name.append(el('strong'),el('small'));
 name.children[0].textContent=t.symbol||t.name||'TOKEN';
 name.children[1].textContent=t.name||t.mint.slice(0,11);
 row.querySelector('.price-text').textContent=fdv(t.fdvUsd);
 row.querySelector('.price-subline').textContent=finite(t.coveredAt)?
  age(now-t.coveredAt)+' ago':'NO FRESH QUOTE';
 updateTrace(row.querySelector('.sparkline'),t.pricePath,'fdvUsd');
 const flow=t.fiveSecond;
 row.querySelector('.buy-sell-label').textContent=flow?
  'B '+fmt(flow.buys)+' / S '+fmt(flow.sells):'NO FLOW';
 row.querySelector('.buy-sell-volume').textContent=flow?.volumeComplete?
  fmt(flow.buySol,2)+' / '+fmt(flow.sellSol,2)+' SOL':'VOL UNKNOWN';
 setMeter(row.querySelector('.volume-meter'),flow);
 row.querySelector('.stage-label').textContent=stageText(t.stage);
 const risk=t.risk||'UNKNOWN',riskNode=row.querySelector('.risk-label');
 riskNode.textContent=risk==='HIGH_RISK'?'HIGH RISK':upper(risk);
 riskNode.className='risk-label '+(risk==='HIGH_RISK'?'risk-high':
  ['UNKNOWN','INCOMPLETE'].includes(risk)?'risk-unknown':'risk-neutral');
 return row;
}
function renderCandidates(data){
 const all=Array.isArray(data.candidates)?data.candidates:[];
 const shown=all.filter(x=>filter==='eligible'?x.eligible:
  filter==='setups'?activeStage.has(x.stage):true);
 reconcile($('candidateRows'),shown,t=>t.mint,
  (t,row,first)=>candidateRow(t,row,first,data.at),
  'No covered high-cap candidates in this view yet.');
 const detail=$('candidateDetail'),picked=all.find(x=>x.mint===selected);
 if(!picked){detail.hidden=true;detail.replaceChildren();return}
 detail.hidden=false;
 const head=el('div','inspect-head');
 head.append(avatar(picked,'lg'));
 const title=el('div','inspect-title');
 title.append(el('strong',null,picked.symbol||picked.name||'TOKEN'),
  el('small',null,picked.name||picked.mint));
 head.append(title,stateChip(stageText(picked.stage),'chip-reclaim'));
 const stats=el('div','inspect-stats');
 for(const [label,value]of [
  ['OBSERVED FDV',fdv(picked.fdvUsd)],
  ['PEAK FDV',fdv(picked.peakFdvUsd)],
  ['DRAWDOWN',signed(finite(picked.drawdownPct)?-picked.drawdownPct*100:null)],
  ['RECOVERY',signed(finite(picked.recoveryPct)?picked.recoveryPct*100:null)],
  ['5S BUY SOL',formatSol(picked.fiveSecond?.buySol)],
  ['5S SELL SOL',formatSol(picked.fiveSecond?.sellSol)],
  ['5S BUYERS',fmt(picked.fiveSecond?.buyers)],
  ['COVERAGE',upper(picked.coverageStatus)],
  ['COVERAGE GAPS',fmt(picked.coverageGaps)]
 ]){
  const box=el('div','inspect-stat');
  box.append(el('span',null,label),el('strong',null,value));stats.append(box);
 }
 const chart=trace(picked.pricePath||[],'fdvUsd',false);
 chart.setAttribute('role','img');chart.setAttribute('aria-hidden','false');
 const chartWrap=el('div','inspector-chart');
 chartWrap.append(el('span',null,'Observed FDV sequence · covered source segment'),chart);
 const inner=el('div','inspect-content');inner.append(stats,chartWrap);
 const flags=(picked.riskFlags||[]).slice(0,3).join(' · ');
 const foot=el('p','inspector-note',
  'Rug risk: '+upper(picked.risk)+'. '+(flags?flags+'. ':'')+
  'No observed signal establishes sellability or a safe trade.');
 detail.replaceChildren(head,inner,foot);
}
function renderModels(data){
 const rows=Array.isArray(data.models)?data.models:[];
 const modelTarget=Number.isSafeInteger(data.researchControls?.minModeledCloses)&&
  data.researchControls.minModeledCloses>0?
  data.researchControls.minModeledCloses:null;
 const frag=document.createDocumentFragment();
 for(const m of rows){
  const card=el('article','model-row');
  const head=el('div','model-top');
  const title=el('div','model-title');
  title.append(el('strong',null,models[m.model]||upper(m.model)),
   el('small',null,'DIP RECLAIM / PAPER MODEL'));
  head.append(title,stateChip(statusText(m.status),
   m.status==='NEGATIVE_MODELED_STRESS'?'chip-risk':'chip-neutral'));
  const metrics=el('div','model-kpis');
  for(const [label,value,raw]of [
   ['MODELED CLOSES',fmt(m.completed),null],
   ['STRESS NET',money(m.stressNetUsd),m.stressNetUsd],
   ['WRITE-OFF CASE',money(m.writeoffScenarioUsd),m.writeoffScenarioUsd]
  ]){
   const cell=el('div');cell.append(el('span',null,label));
   const n=el('b',null,value);priceDirection(n,raw);
   cell.append(n);metrics.append(cell);
  }
  const progress=el('div','model-progress');
  const label=el('div','progress-label');
  label.append(el('span',null,'MODELED SAMPLE COLLECTION'),
   el('b',null,fmt(m.completed)+' / '+(modelTarget===null?'—':fmt(modelTarget))));
  const track=el('div','progress-track');
  const fill=el('span','progress-fill');
  fill.style.width=modelTarget===null?'0%':
   Math.max(0,Math.min(100,100*(m.completed||0)/modelTarget))+'%';
  track.append(fill);progress.append(label,track);
  const line=el('div','model-note',
   fmt(m.attempts)+' candidate attempts · '+fmt(m.blocked)+' blocked · '+
   fmt(m.unresolved)+' unresolved · '+fmt(m.failedGates?.length||0)+' unmet gates');
  card.append(head,metrics,progress,line);frag.append(card);
 }
 if(!rows.length)frag.append(el('p','empty','No DIP research evidence yet.'));
 $('modelRows').replaceChildren(frag);
}
function renderSampleFlow(data){
 const list=data.pipeline?.subscriptions||[];
 let buys=0,sells=0,buySol=0,sellSol=0,complete=true;
 const unique=new Set();
 for(const t of list){
  if(!t?.mint||unique.has(t.mint))continue;
  unique.add(t.mint);
  if(!t.tracking&&!t.confirmed)continue;
  const flow=t.fiveSecond;
  if(!flow){complete=false;continue}
  buys+=finite(flow.buys)?flow.buys:0;
  sells+=finite(flow.sells)?flow.sells:0;
  if(!flow.volumeComplete||!finite(flow.buySol)||!finite(flow.sellSol))
   complete=false;
  else{buySol+=flow.buySol;sellSol+=flow.sellSol}
 }
 set('flowBuyCount',fmt(buys),true);
 set('flowSellCount',fmt(sells),true);
 set('flowBuySol',complete?formatSol(buySol):'INCOMPLETE',true);
 set('flowSellSol',complete?formatSol(sellSol):'INCOMPLETE',true);
 const share=complete&&buySol+sellSol>0?100*buySol/(buySol+sellSol):null;
 set('flowBuyShare',finite(share)?share.toFixed(1)+'%':'—',true);
 const bar=$('flowBarBuy');
 bar.style.width=finite(share)?share.toFixed(1)+'%':'0%';
 bar.parentElement.classList.toggle('is-unavailable',!finite(share));
}
// Evidence-based subscription rotation, with explicit distinction between
// excluded candidates and subscriptions the provider actually released.
function renderSubscriptionHygiene(data){
 const report=data.subscriptionHygiene||{};
 const counts=report.counts||{};
 set('hygieneExcluded',fmt(report.currentlyExcluded),true);
 set('hygieneRisk',fmt((counts.highRisk||0)+(counts.severeCollapse||0)+(counts.creatorDump||0)),true);
 set('hygieneNoTrades',fmt(counts.noTrades),true);
 set('hygieneWeak',fmt((counts.lowVolume||0)+(counts.thinTrades||0)),true);
 set('hygieneStatus',report.enabled?
  fmt(counts.unsubscribeRequests)+' REQUESTS · '+
  fmt(counts.unsubscribeAcknowledged)+' ACKS':'DISABLED');
 const translations={
  CONFIRMED_HIGH_RISK:'VERIFIED RISK FLAG',
  OBSERVED_SEVERE_COLLAPSE:'SEVERE FDV DROP',
  OBSERVED_CREATOR_SELL_COLLAPSE:'CREATOR-SELL DROP',
  NO_RECENT_TRADES:'NO RECENT TRADES',
  LOW_BUY_VOLUME:'WEAK BUY VOLUME',
  THIN_TRADE_ACTIVITY:'THIN TRADE COUNT',
  MAX_MONITOR_AGE:'MAX MONITOR AGE'
 };
 const rows=(report.lastExcluded||[]).slice(0,8);
 const known=[...(data.pipeline?.launches||[]),
  ...(data.pipeline?.subscriptions||[]),...(data.candidates||[])];
 reconcile($('hygieneRows'),rows,x=>x.mint,(x,row,first)=>{
  const token=known.find(t=>t.mint===x.mint)||{mint:x.mint};
  if(first){
   row=el('div','ops-row row-new');
   const identity=el('div','ops-identity');
   identity.append(el('span','avatar-mount'),el('span','ops-name'));
   const reason=el('div','ops-reason');
   reason.append(el('strong','ops-badge'),el('small','ops-timer'));
   row.append(identity,reason);
  }
  setCoinAvatar(row.querySelector('.avatar-mount'),token);
  const name=row.querySelector('.ops-name');
  if(!name.firstChild)name.append(el('strong'),el('small'));
  name.children[0].textContent=token.symbol||token.name||
   String(x.mint).slice(0,9);
  name.children[1].textContent=String(x.mint).slice(0,8)+'…';
  const reason=translations[x.reason]||upper(x.reason);
  const badge=row.querySelector('.ops-badge');
  badge.textContent=reason;
  badge.className='ops-badge '+(['CONFIRMED_HIGH_RISK',
   'OBSERVED_SEVERE_COLLAPSE','OBSERVED_CREATOR_SELL_COLLAPSE'].includes(x.reason)?
   'negative':'warning');
  row.querySelector('.ops-timer').textContent=
   x.reason==='CONFIRMED_HIGH_RISK'?'SESSION BLOCK':
   finite(x.until)?'Retry review in '+age(x.until-data.at):'Review unknown';
  return row;
 },'No token exclusions yet. The scanner is still sampling.');
}
function renderOrganicResearch(data){
 const report=data.organicVolumeExpansion||{};
 const counts=report.counts||{},outcomes=report.outcomes||{};
 set('organicSignals',fmt(counts.signals),true);
 set('organicRisk',fmt(counts.riskBlocked),true);
 set('organic30s',fmt(outcomes['30000']?.n),true);
 set('organic90s',fmt(outcomes['90000']?.n),true);
 const list=(report.signals||[]).slice(0,7);
 const known=[...(data.pipeline?.launches||[]),
  ...(data.pipeline?.subscriptions||[]),...(data.candidates||[])];
 reconcile($('organicRows'),list,x=>x.id,(x,row,first)=>{
  const token=known.find(t=>t.mint===x.mint)||{mint:x.mint};
  if(first){
   row=el('div','ops-row research-row row-new');
   const identity=el('div','ops-identity');
   identity.append(el('span','avatar-mount'),el('span','ops-name'));
   const stats=el('div','ops-reason');
   stats.append(el('strong','ops-badge'),el('small','ops-timer'));
   row.append(identity,stats);
  }
  setCoinAvatar(row.querySelector('.avatar-mount'),token);
  const name=row.querySelector('.ops-name');
  if(!name.firstChild)name.append(el('strong'),el('small'));
  name.children[0].textContent=token.symbol||token.name||
   String(x.mint).slice(0,9);
  const wallets=fmt(x.evidence?.uniqueObservedBuyerWallets);
  name.children[1].textContent=fdv(x.fdvUsd)+' FDV · '+wallets+
   ' observed buyer addresses';
  const badge=row.querySelector('.ops-badge');
  badge.textContent=x.status==='MONITORING'?'TRACKING OUTCOME':
   x.status==='COMPLETE'?'OUTCOMES RECORDED':upper(x.status);
  badge.className='ops-badge '+(x.status.startsWith('UNRESOLVED')?
   'warning':x.status==='COMPLETE'?'positive':'');
  const last=x.outcomes?.['30000'];
  row.querySelector('.ops-timer').textContent=
   last?.status==='OBSERVED_FDV_CHANGE'?
   '30s observed FDV '+signed(last.changePct):
   x.status==='MONITORING'?'Waiting for later covered trades':
   'Follow-up unverified';
  return row;
 },'No risk-verified breakout yet. This is a separate prospective study.');
}
function renderExecutionEvidence(data){
 const report=data.executionEvidence||{};
 const n=report.counters||{};
 set('executionObserved',fmt(n.observed),true);
 set('executionExplicit',fmt(n.explicitContext),true);
 set('executionCorroborated',fmt(n.sourceCorroborated),true);
 set('executionModelEligible',fmt(n.modelReserveEligible),true);
 set('executionRealFills',fmt(n.realFillsVerified??0));
 const reasons=Object.entries(report.byFailure||{})
  .filter(([,count])=>finite(count)&&count>0)
  .sort((a,b)=>b[1]-a[1]).slice(0,4)
  .map(([name,count])=>upper(name)+': '+fmt(count));
 set('executionMissingReasons',reasons.length?
  'TOP EVIDENCE GAPS · '+reasons.join('  ·  '):
  'No blocked receipt causes recorded yet (current process only).');
}
function render(data){
 current=data;
 const connected=!down&&data.feed?.status==='HEALTHY';
 set('mode',data.mode==='SYNTHETIC_DEMO'?'SYNTHETIC DEMO':'RESEARCH ONLY');
 const status=$('connection');
 status.dataset.health=down?'DISCONNECTED':data.feed?.status||'UNKNOWN';
 status.replaceChildren(el('i'),document.createTextNode(
  down?' OFFLINE':connected?' LIVE FEED':' '+upper(data.feed?.status)));
 set('heroLiveState',connected?'Live provider observations':
  down?'Feed disconnected':'Feed status: '+upper(data.feed?.status));
 set('countObserved',fmt(data.counters?.observedHighCap),true);
 set('countEligible',fmt(data.counters?.eligibleHighCap),true);
 set('countSetups',fmt(data.counters?.activeSetups),true);
 set('countEntries',fmt(data.counters?.modeledEntries),true);
 set('countUnresolved',fmt(data.counters?.unresolved));
 set('verifiedTrades','0');
 set('qualification','NOT VALIDATED');
 set('feedStatus',down?'OFFLINE':upper(data.feed?.status));
 set('feedSlots',fmt(data.feed?.tracking)+' / '+fmt(data.feed?.capacity));
 set('fxStatus',data.fx?.fresh?
  money(data.fx.solUsd)+' · fresh':'STALE / UNKNOWN');
 set('journalStatus',data.mode==='SYNTHETIC_DEMO'?'DEMO ONLY':
  data.journal?.healthy&&!data.journal?.hasKnownGaps?'RECORDING':'CHECK REQUIRED');
 set('lastRefresh',finite(data.at)?
  'UPDATED '+new Date(data.at).toLocaleTimeString():'—');
 const issues=[];
 if(data.feed?.status!=='HEALTHY')issues.push('Feed: '+upper(data.feed?.status));
 if(!data.fx?.fresh)issues.push('SOL/USD quote stale or unavailable');
 if(data.mode!=='SYNTHETIC_DEMO'&&(!data.journal?.healthy||data.journal?.hasKnownGaps))
  issues.push('Journal integrity not verified');
 if(data.evidence?.forwardQuarantine)
  issues.push('Forward validation quarantined: '+data.evidence.forwardQuarantine);
 for(const x of data.evidence?.storageWarnings||[])issues.push(x);
 set('systemWarning',issues.length?issues.join(' · ').slice(0,620):
  'Local research feed and journal checks appear healthy. Actual execution remains unverified.');
 renderSampleFlow(data);renderPipeline(data);renderCandidates(data);
 renderModels(data);renderSubscriptionHygiene(data);renderOrganicResearch(data);
 renderExecutionEvidence(data);
 lastRefresh=Date.now();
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
  else set('systemWarning','Focused dashboard API unavailable: '+
    String(error.message).slice(0,100));
 }finally{
  inflight=false;
  if(rerun){rerun=false;void refresh()}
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
 debounce=setTimeout(()=>{debounce=null;void refresh()},450);
};
stream.onerror=()=>{down=true;if(current)render(current)};
setInterval(()=>{if(Date.now()-lastRefresh>=4500)void refresh()},1500);
void refresh();
