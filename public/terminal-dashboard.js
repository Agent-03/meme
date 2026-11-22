// MEME RADAR terminal dashboard: presentation only, no trading or wallet actions.
// All balances and events come from the existing read-only /api/state payload.
(function(root){
 'use strict';
 const doc=root.document;
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const fmt=(x,d=0)=>finite(x)?x.toLocaleString('en-US',{maximumFractionDigits:d}):'—';
 const money=x=>finite(x)?'$'+x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
 const signed=x=>finite(x)?(x>=0?'+':'−')+money(Math.abs(x)):'—';
 const known=x=>finite(x)?x:null;
 const byId=id=>doc?.getElementById(id);
 const set=(id,value)=>{const node=byId(id);if(node)node.textContent=String(value)};
 const NS='http://www.w3.org/2000/svg';
 const svg=(name,attrs={})=>{
  const item=doc.createElementNS(NS,name);
  for(const [key,val] of Object.entries(attrs))item.setAttribute(key,String(val));
  return item;
 };
 const time=t=>finite(t)?new Date(t).toLocaleTimeString('en-US',
  {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';

 // Funded accounts ONLY. 2.0 is a separate unfinanced comparison and
 // must never inflate the combined $2k starting capital or funded win rate.
 function summary(s={}){
  const first=s.paperAccountFirstAlert||{},v21=s.paperAccountV21||{};
  const both=(key)=>finite(first[key])&&finite(v21[key])?
   first[key]+v21[key]:null;
  const closed=both('closed'),wins=both('wins');
  return {
   equity:both('estimatedEquityUsd'),
   starting:both('startingBalanceUsd'),
   realized:both('realizedProxyPnlUsd'),
   wins,closed,winRate:finite(closed)&&closed>0&&finite(wins)?100*wins/closed:null,
   open:both('open'),exposure:finite(first.openCostBasisUsd)&&
    finite(v21.openCostBasisUsd)&&finite(first.unresolvedCostBasisUsd)&&
    finite(v21.unresolvedCostBasisUsd)?
    first.openCostBasisUsd+first.unresolvedCostBasisUsd+
    v21.openCostBasisUsd+v21.unresolvedCostBasisUsd:null,
   feedStatus:s.feed?.status||'UNKNOWN',covered:s.capacity?.confirmed??null,
   slots:s.capacity?.slots??null,mode:s.mode||'UNKNOWN'
  };
 }
 function activity(s={}){
  const mints=new Map((s.tokens||[]).map(t=>[t.mint,t]));
  const supported={
   launch:'LAUNCH',trade:'TRADE',entry_signal:'SIGNAL',
   research_signal:'SIGNAL',first_alert_trade:'FIRST ALERT',
   selective_first_alert_trade:'SELECTIVE 2.0',
   selective_v21_trade:'SELECTIVE 2.1',
   coverage_gap:'COVERAGE',feed_health_transition:'FEED',
   market_sentiment_transition:'SENTIMENT'
  };
  return (Array.isArray(s.activity)?s.activity:[]).filter(a=>
   a&&supported[a.type]&&finite(a.at)).slice(0,10).map(a=>{
    const token=mints.get(a.mint);
    let kind=supported[a.type],detail='';
    if(a.type==='trade'){
     kind=a.side==='buy'?'BUY':a.side==='sell'?'SELL':'TRADE';
     detail=finite(a.sol)?fmt(a.sol,3)+' SOL observed':'Confirmed observed trade';
    }else if(a.type==='launch')detail='New launch received';
    else if(a.type==='market_sentiment_transition')
     detail=(a.from||'UNKNOWN')+' → '+(a.to||'UNKNOWN');
    else if(a.type==='feed_health_transition')
     detail=(a.from||'UNKNOWN')+' → '+(a.to||'UNKNOWN');
    else if(a.type==='coverage_gap')detail='Observed subscription gap';
    else if(a.type==='entry_signal'||a.type==='research_signal')
     detail='Signal recorded';
    else detail=(a.action||a.status||'Paper strategy update').replaceAll('_',' ');
    return {id:Number.isSafeInteger(a.id)&&a.id>0?a.id:null,
     at:a.at,kind,detail,
     symbol:token?.symbol||token?.name||null,
     mint:a.mint||null,
     available:!!token};
   });
 }
 let snapshots=[],runId=null,lastSampleAt=0,windowMs=3600000;
 let activityHydrated=false,activityRunId=null,activityMaxId=0;
 const activitySeen=new Set(),activityQueue=[];
 let activityTimer=null;
 const ACTIVITY_ROW_LIMIT=10,ACTIVITY_POP_SPACING_MS=220;
 const activityKey=x=>x.id!==null?'event:'+x.id:
  'legacy:'+JSON.stringify([x.at,x.kind,x.mint,x.detail]);
 function rememberActivity(key){
  activitySeen.add(key);
  if(activitySeen.size>256)activitySeen.delete(activitySeen.values().next().value);
 }
 function resetActivity(feed){
  if(activityTimer!==null&&typeof root.clearTimeout==='function')
   root.clearTimeout(activityTimer);
  activityTimer=null;activityQueue.length=0;activitySeen.clear();
  activityHydrated=false;activityMaxId=0;
  feed.replaceChildren();
 }
 function setActivityCount(feed){
  set('neoActivityCount',fmt(feed.children.length)+' / 10 LATEST');
 }
 function activityRow(x){
  const item=doc.createElement(x.available&&x.mint?'button':'div');
  item.className='neo-event-row';item.dataset.kind=x.kind;
  item.dataset.activityKey=activityKey(x);
  if(x.available&&x.mint){
   item.type='button';item.title='Inspect '+(x.symbol||x.mint);
   item.addEventListener('click',()=>root.dispatchEvent(new CustomEvent(
    'meme:inspect',{detail:{mint:x.mint}})));
  }
  const clock=doc.createElement('time');clock.textContent=time(x.at);
  clock.dateTime=new Date(x.at).toISOString();
  const type=doc.createElement('strong');type.className='neo-event-type';
  type.textContent=x.kind;
  const label=doc.createElement('span');label.className='neo-event-token';
  label.textContent=x.symbol?('
 const MAX_SNAPSHOTS=450;
 // Browser-session snapshots are intentionally not misrepresented as historic
 // backfill; a restart or page reload starts a new balance history.
 function updateSnapshots(s,now){
  const run=typeof s.journal?.runId==='string'?s.journal.runId:null;
  if(run!==runId){snapshots=[];lastSampleAt=0;runId=run;}
  const amount=summary(s).equity;
  if(s.connected!==true||!finite(amount)||!finite(now)||now-lastSampleAt<10000)return;
  snapshots.push({at:now,value:amount});
  lastSampleAt=now;
  if(snapshots.length>MAX_SNAPSHOTS)snapshots.splice(0,snapshots.length-MAX_SNAPSHOTS);
 }
 function chartPoints(series,{now=Date.now(),window=windowMs}={}){
  const start=now-window,accepted=(Array.isArray(series)?series:[])
   .filter(p=>finite(p?.at)&&finite(p?.value)&&p.at>=start&&p.at<=now)
   .sort((a,b)=>a.at-b.at);
  const values=accepted.map(p=>p.value);
  const min=values.length?Math.min(...values):null;
  const max=values.length?Math.max(...values):null;
  const spread=finite(min)&&finite(max)?Math.max(4,(max-min)*1.2):null;
  const center=finite(min)&&finite(max)?(min+max)/2:null;
  const low=finite(center)?center-spread/2:null;
  const high=finite(center)?center+spread/2:null;
  return {points:accepted.map(p=>({
   ...p,x:Math.round((38+(p.at-start)/window*842)*10)/10,
   y:Math.round((215-(p.value-low)/(high-low)*170)*10)/10
  })),low,high,from:start,to:now};
 }
 function drawChart(s,now){
  const rootSvg=byId('paperEquityChart');if(!rootSvg)return;
  const view=chartPoints(snapshots,{now,window:windowMs});
  const elements=[];
  for(let i=0;i<=4;i++){
   const y=45+i*42.5;
   elements.push(svg('line',{x1:38,x2:880,y1:y,y2:y,
    stroke:'#243447','stroke-width':1}));
   if(finite(view.low)&&finite(view.high)){
    const t=svg('text',{x:32,y:y+4,'text-anchor':'end',
     fill:'#8099ae','font-size':11});
    t.textContent=money(view.high-(view.high-view.low)*i/4);
    elements.push(t);
   }
  }
  for(let i=0;i<=6;i++){
   const x=38+i*842/6;
   elements.push(svg('line',{x1:x,x2:x,y1:45,y2:215,
    stroke:'#172734','stroke-width':1}));
  }
  if(view.points.length>=2){
   const slices=[];let segment=[];
   for(const point of view.points){
    const prior=segment.at(-1);
    if(prior&&point.at-prior.at>30000){slices.push(segment);segment=[];}
    segment.push(point);
   }
   if(segment.length)slices.push(segment);
   for(const chunk of slices){
    if(chunk.length<2)continue;
    const d=chunk.map((p,i)=>(i?'L':'M')+p.x+' '+p.y).join(' ');
    elements.push(svg('path',{d,fill:'none',stroke:'#5ef3e5',
     'stroke-width':2.5,'stroke-linecap':'round',
     'stroke-linejoin':'round',class:'neo-equity-path'}));
   }
   const last=view.points.at(-1);
   elements.push(svg('circle',{cx:last.x,cy:last.y,r:4.5,fill:'#5df9e1'}));
  }else{
   const text=svg('text',{x:460,y:135,'text-anchor':'middle',
    fill:'#92a9bd','font-size':16});
   text.textContent='Collecting observed paper FDV-proxy equity';
   elements.push(text);
  }
  rootSvg.replaceChildren(...elements);
  const newest=view.points.at(-1);
  const observed=finite(newest?.at)?time(newest.at):'—';
  rootSvg.setAttribute('aria-label',view.points.length+
   ' observed paper-equity samples this browser session. Latest '+observed);
  set('paperEquityNote',view.points.length+
   ' observed snapshots · session only · no historical backfill');
 }
 function drawActivity(s){
  const feed=byId('neoActivityFeed');if(!feed)return;
  const entries=activity(s); // Ten newest eligible received events.
  set('neoActivityCount',fmt(entries.length)+' / 10 LATEST');
  // Backend sequence ids distinguish events sharing a timestamp and symbol.
  // Legacy payloads lacking ids use a harmless, content-based fallback.
  const keys=entries.map(x=>x.id!==null?'event:'+x.id:
   'legacy:'+JSON.stringify([x.at,x.kind,x.mint,x.detail]));
  const stamp=entries.map((x,i)=>JSON.stringify(
   [keys[i],x.symbol,x.available,x.detail])).join('|');
  if(stamp===lastFeedSignature)return;
  lastFeedSignature=stamp;
  const previousKeys=visibleActivityKeys;
  visibleActivityKeys=new Set(keys);
  // Initial hydration paints quietly; only genuinely arriving events pop.
  const animateNew=activityHydrated;
  activityHydrated=true;
  if(!entries.length){
   const p=doc.createElement('p');p.className='neo-activity-empty';
   p.textContent='Waiting for observed launches, trades and strategy signals. Feed begins when this server receives events.';
   feed.replaceChildren(p);return;
  }
  let newIndex=0;
  const rows=entries.map((x,i)=>{
   const clickable=x.available&&x.mint;
   const item=doc.createElement(clickable?'button':'div');
   item.className='neo-event-row';item.dataset.kind=x.kind;
   if(animateNew&&!previousKeys.has(keys[i])){
    item.className+=' neo-event-pop';
    // Stagger when several events arrive in the same API refresh.
    item.setAttribute('style','--neo-pop-delay:'+Math.min(newIndex++,5)*45+'ms');
   }
   if(clickable){
    item.type='button';item.title='Inspect '+(x.symbol||x.mint);
    item.addEventListener('click',()=>root.dispatchEvent(new CustomEvent(
     'meme:inspect',{detail:{mint:x.mint}})));
   }
   const clock=doc.createElement('time');clock.textContent=time(x.at);
   clock.dateTime=new Date(x.at).toISOString();
   const type=doc.createElement('strong');type.className='neo-event-type';
   type.textContent=x.kind;
   const label=doc.createElement('span');label.className='neo-event-token';
   label.textContent=x.symbol?('$'+x.symbol.replace(/^\$/,'')):
    x.mint?(x.mint.slice(0,7)+'…'):'SYSTEM';
   const detail=doc.createElement('span');detail.className='neo-event-detail';
   detail.textContent=x.detail;
   item.append(clock,type,label,detail);return item;
  });
  feed.replaceChildren(...rows);
  feed.scrollTop=0;
 }
 function render(s){
  if(!doc)return;
  const stats=summary(s),now=Date.now();
  updateSnapshots(s,now);
  set('neoEquity',money(stats.equity));
  set('neoEquitySub',finite(stats.starting)?
   'Starting paper cash '+money(stats.starting):'Paper account evidence unavailable');
  set('neoRealized',signed(stats.realized));
  set('neoRealizedSub','Combined funded accounts · FDV proxy');
  set('neoWinRate',finite(stats.winRate)?fmt(stats.winRate,1)+'%':'—');
  set('neoWinRateSub',finite(stats.closed)?
   fmt(stats.wins)+' wins / '+fmt(stats.closed)+' closed':'Awaiting funded trades');
  set('neoOpen',fmt(stats.open));
  set('neoOpenSub',finite(stats.exposure)?
   'Cost basis '+money(stats.exposure):'Exposure unverified');
  set('neoFeedStatus',stats.feedStatus.replaceAll('_',' '));
  set('neoFeedSub',fmt(stats.covered)+' confirmed / '+fmt(stats.slots)+' slots');
  const headline=byId('neoFeedStatus')?.parentElement;
  if(headline)headline.dataset.feed=stats.feedStatus;
  const online=!!s.connected;
  set('neoTerminalMode',s.mode==='DEMO'?'SYNTHETIC DEMO':
   online?'RESEARCH LIVE':'STREAM OFFLINE');
  set('neoCycle','SOURCE '+(s.mode==='DEMO'?'SYNTHETIC':'PUMPDEV')+
   ' · '+fmt(s.trades)+' OBSERVED TRADES');
  set('neoEquityLatest',money(stats.equity));
  const eq=byId('neoEquityLatest');
  if(eq)eq.dataset.available=String(finite(stats.equity));
  drawChart(s,now);drawActivity(s);
 }
 function init(){
  if(!doc)return;
  for(const button of doc.querySelectorAll('[data-equity-window]')){
   button.addEventListener('click',()=>{
    const value=Number(button.dataset.equityWindow);
    if(![900000,3600000,21600000].includes(value))return;
    windowMs=value;
    for(const el of doc.querySelectorAll('[data-equity-window]')){
     const active=el===button;el.classList.toggle('active',active);
     el.setAttribute('aria-pressed',String(active));
    }
    drawChart({},Date.now());
   });
  }
 }
 root.MemeTerminalDashboard=Object.freeze({
  render,init,summary,activity,chartPoints
 });
})(typeof window!=='undefined'?window:globalThis);
+x.symbol.replace(/^\$/,'')):
   x.mint?(x.mint.slice(0,7)+'…'):'SYSTEM';
  const detail=doc.createElement('span');detail.className='neo-event-detail';
  detail.textContent=x.detail;
  item.append(clock,type,label,detail);
  return item;
 }
 function showNextActivity(){
  activityTimer=null;
  if(!activityQueue.length)return;
  const feed=byId('neoActivityFeed');
  if(!feed){activityQueue.length=0;return;}
  const x=activityQueue.shift();
  if(feed.children.length===1&&feed.children[0].className==='neo-activity-empty')
   feed.replaceChildren();
  const row=activityRow(x);
  row.className+=' neo-event-pop';
  feed.prepend(row);
  while(feed.children.length>ACTIVITY_ROW_LIMIT)
   feed.removeChild(feed.lastElementChild);
  feed.scrollTop=0;
  setActivityCount(feed);
  if(typeof root.setTimeout==='function')
   activityTimer=root.setTimeout(showNextActivity,ACTIVITY_POP_SPACING_MS);
 }
 const MAX_SNAPSHOTS=450;
 // Browser-session snapshots are intentionally not misrepresented as historic
 // backfill; a restart or page reload starts a new balance history.
 function updateSnapshots(s,now){
  const run=typeof s.journal?.runId==='string'?s.journal.runId:null;
  if(run!==runId){snapshots=[];lastSampleAt=0;runId=run;}
  const amount=summary(s).equity;
  if(s.connected!==true||!finite(amount)||!finite(now)||now-lastSampleAt<10000)return;
  snapshots.push({at:now,value:amount});
  lastSampleAt=now;
  if(snapshots.length>MAX_SNAPSHOTS)snapshots.splice(0,snapshots.length-MAX_SNAPSHOTS);
 }
 function chartPoints(series,{now=Date.now(),window=windowMs}={}){
  const start=now-window,accepted=(Array.isArray(series)?series:[])
   .filter(p=>finite(p?.at)&&finite(p?.value)&&p.at>=start&&p.at<=now)
   .sort((a,b)=>a.at-b.at);
  const values=accepted.map(p=>p.value);
  const min=values.length?Math.min(...values):null;
  const max=values.length?Math.max(...values):null;
  const spread=finite(min)&&finite(max)?Math.max(4,(max-min)*1.2):null;
  const center=finite(min)&&finite(max)?(min+max)/2:null;
  const low=finite(center)?center-spread/2:null;
  const high=finite(center)?center+spread/2:null;
  return {points:accepted.map(p=>({
   ...p,x:Math.round((38+(p.at-start)/window*842)*10)/10,
   y:Math.round((215-(p.value-low)/(high-low)*170)*10)/10
  })),low,high,from:start,to:now};
 }
 function drawChart(s,now){
  const rootSvg=byId('paperEquityChart');if(!rootSvg)return;
  const view=chartPoints(snapshots,{now,window:windowMs});
  const elements=[];
  for(let i=0;i<=4;i++){
   const y=45+i*42.5;
   elements.push(svg('line',{x1:38,x2:880,y1:y,y2:y,
    stroke:'#243447','stroke-width':1}));
   if(finite(view.low)&&finite(view.high)){
    const t=svg('text',{x:32,y:y+4,'text-anchor':'end',
     fill:'#8099ae','font-size':11});
    t.textContent=money(view.high-(view.high-view.low)*i/4);
    elements.push(t);
   }
  }
  for(let i=0;i<=6;i++){
   const x=38+i*842/6;
   elements.push(svg('line',{x1:x,x2:x,y1:45,y2:215,
    stroke:'#172734','stroke-width':1}));
  }
  if(view.points.length>=2){
   const slices=[];let segment=[];
   for(const point of view.points){
    const prior=segment.at(-1);
    if(prior&&point.at-prior.at>30000){slices.push(segment);segment=[];}
    segment.push(point);
   }
   if(segment.length)slices.push(segment);
   for(const chunk of slices){
    if(chunk.length<2)continue;
    const d=chunk.map((p,i)=>(i?'L':'M')+p.x+' '+p.y).join(' ');
    elements.push(svg('path',{d,fill:'none',stroke:'#5ef3e5',
     'stroke-width':2.5,'stroke-linecap':'round',
     'stroke-linejoin':'round',class:'neo-equity-path'}));
   }
   const last=view.points.at(-1);
   elements.push(svg('circle',{cx:last.x,cy:last.y,r:4.5,fill:'#5df9e1'}));
  }else{
   const text=svg('text',{x:460,y:135,'text-anchor':'middle',
    fill:'#92a9bd','font-size':16});
   text.textContent='Collecting observed paper FDV-proxy equity';
   elements.push(text);
  }
  rootSvg.replaceChildren(...elements);
  const newest=view.points.at(-1);
  const observed=finite(newest?.at)?time(newest.at):'—';
  rootSvg.setAttribute('aria-label',view.points.length+
   ' observed paper-equity samples this browser session. Latest '+observed);
  set('paperEquityNote',view.points.length+
   ' observed snapshots · session only · no historical backfill');
 }
 function drawActivity(s){
  const feed=byId('neoActivityFeed');if(!feed)return;
  const entries=activity(s); // Ten newest eligible received events.
  set('neoActivityCount',fmt(entries.length)+' / 10 LATEST');
  // Backend sequence ids distinguish events sharing a timestamp and symbol.
  // Legacy payloads lacking ids use a harmless, content-based fallback.
  const keys=entries.map(x=>x.id!==null?'event:'+x.id:
   'legacy:'+JSON.stringify([x.at,x.kind,x.mint,x.detail]));
  const stamp=entries.map((x,i)=>JSON.stringify(
   [keys[i],x.symbol,x.available,x.detail])).join('|');
  if(stamp===lastFeedSignature)return;
  lastFeedSignature=stamp;
  const previousKeys=visibleActivityKeys;
  visibleActivityKeys=new Set(keys);
  // Initial hydration paints quietly; only genuinely arriving events pop.
  const animateNew=activityHydrated;
  activityHydrated=true;
  if(!entries.length){
   const p=doc.createElement('p');p.className='neo-activity-empty';
   p.textContent='Waiting for observed launches, trades and strategy signals. Feed begins when this server receives events.';
   feed.replaceChildren(p);return;
  }
  let newIndex=0;
  const rows=entries.map((x,i)=>{
   const clickable=x.available&&x.mint;
   const item=doc.createElement(clickable?'button':'div');
   item.className='neo-event-row';item.dataset.kind=x.kind;
   if(animateNew&&!previousKeys.has(keys[i])){
    item.className+=' neo-event-pop';
    // Stagger when several events arrive in the same API refresh.
    item.setAttribute('style','--neo-pop-delay:'+Math.min(newIndex++,5)*45+'ms');
   }
   if(clickable){
    item.type='button';item.title='Inspect '+(x.symbol||x.mint);
    item.addEventListener('click',()=>root.dispatchEvent(new CustomEvent(
     'meme:inspect',{detail:{mint:x.mint}})));
   }
   const clock=doc.createElement('time');clock.textContent=time(x.at);
   clock.dateTime=new Date(x.at).toISOString();
   const type=doc.createElement('strong');type.className='neo-event-type';
   type.textContent=x.kind;
   const label=doc.createElement('span');label.className='neo-event-token';
   label.textContent=x.symbol?('$'+x.symbol.replace(/^\$/,'')):
    x.mint?(x.mint.slice(0,7)+'…'):'SYSTEM';
   const detail=doc.createElement('span');detail.className='neo-event-detail';
   detail.textContent=x.detail;
   item.append(clock,type,label,detail);return item;
  });
  feed.replaceChildren(...rows);
  feed.scrollTop=0;
 }
 function render(s){
  if(!doc)return;
  const stats=summary(s),now=Date.now();
  updateSnapshots(s,now);
  set('neoEquity',money(stats.equity));
  set('neoEquitySub',finite(stats.starting)?
   'Starting paper cash '+money(stats.starting):'Paper account evidence unavailable');
  set('neoRealized',signed(stats.realized));
  set('neoRealizedSub','Combined funded accounts · FDV proxy');
  set('neoWinRate',finite(stats.winRate)?fmt(stats.winRate,1)+'%':'—');
  set('neoWinRateSub',finite(stats.closed)?
   fmt(stats.wins)+' wins / '+fmt(stats.closed)+' closed':'Awaiting funded trades');
  set('neoOpen',fmt(stats.open));
  set('neoOpenSub',finite(stats.exposure)?
   'Cost basis '+money(stats.exposure):'Exposure unverified');
  set('neoFeedStatus',stats.feedStatus.replaceAll('_',' '));
  set('neoFeedSub',fmt(stats.covered)+' confirmed / '+fmt(stats.slots)+' slots');
  const headline=byId('neoFeedStatus')?.parentElement;
  if(headline)headline.dataset.feed=stats.feedStatus;
  const online=!!s.connected;
  set('neoTerminalMode',s.mode==='DEMO'?'SYNTHETIC DEMO':
   online?'RESEARCH LIVE':'STREAM OFFLINE');
  set('neoCycle','SOURCE '+(s.mode==='DEMO'?'SYNTHETIC':'PUMPDEV')+
   ' · '+fmt(s.trades)+' OBSERVED TRADES');
  set('neoEquityLatest',money(stats.equity));
  const eq=byId('neoEquityLatest');
  if(eq)eq.dataset.available=String(finite(stats.equity));
  drawChart(s,now);drawActivity(s);
 }
 function init(){
  if(!doc)return;
  for(const button of doc.querySelectorAll('[data-equity-window]')){
   button.addEventListener('click',()=>{
    const value=Number(button.dataset.equityWindow);
    if(![900000,3600000,21600000].includes(value))return;
    windowMs=value;
    for(const el of doc.querySelectorAll('[data-equity-window]')){
     const active=el===button;el.classList.toggle('active',active);
     el.setAttribute('aria-pressed',String(active));
    }
    drawChart({},Date.now());
   });
  }
 }
 root.MemeTerminalDashboard=Object.freeze({
  render,init,summary,activity,chartPoints
 });
})(typeof window!=='undefined'?window:globalThis);
