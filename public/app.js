'use strict';
const $=id=>document.getElementById(id);
const e=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n};
const xmlns='http://www.w3.org/2000/svg';
const svg=(tag,attributes={})=>{const n=document.createElementNS(xmlns,tag);for(const[k,v]of Object.entries(attributes))n.setAttribute(k,String(v));return n};
const usd=v=>{
 if(v===null||v===undefined||!Number.isFinite(Number(v)))return '—';
 const n=Number(v),a=Math.abs(n);
 return '$'+(a>=1e9?(n/1e9).toFixed(2)+'B':a>=1e6?(n/1e6).toFixed(2)+'M':a>=1e3?(n/1e3).toFixed(1)+'K':n.toFixed(2));
};
const num=(v,d=2)=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('en-US',{maximumFractionDigits:d});
const percent=(v)=>v===null||v===undefined?'—':(v*100).toFixed(0)+'%';
const ago=t=>t?Math.max(0,Math.floor((Date.now()-t)/1000))+'s ago':'Not observed';
const age=t=>{const s=Math.max(0,Math.floor((Date.now()-Number(t))/1000));return s<60?s+'s':s<3600?Math.floor(s/60)+'m':Math.floor(s/3600)+'h'};
const safeUrl=url=>{try{const u=new URL(url);return u.protocol==='https:'?u.href:null}catch{return null}};
const STATUS={QUEUED:'QUEUED',SAMPLING:'SAMPLING',MONITORING:'MONITORING',ENTRY_WATCH:'ENTRY WATCH',REJECTED:'REJECTED',EXPIRED:'EXPIRED'};
const SIGNAL_LABELS={POTENTIAL_RUNNER:'RUNNER',ENTRY_OPPORTUNITY:'ENTRY WATCH',
 PINNED_MONITORING:'PINNED',MOMENTUM_WEAKENING:'VOLUME DOWN',
 EXIT_WARNING:'EXIT RISK',EXIT_ZONE_WATCH:'EXIT ZONE',
 DATA_STALE:'STALE',DATA_GAP:'NO STREAM',NOT_MONITORED:'',SCANNING:''};
const SETUP_LABELS={EARLY_ACCUMULATION:'EARLY',MOMENTUM_BREAKOUT:'BREAKOUT',SELL_ABSORPTION:'RECOVERY',FAST_PAPER_ENTRY:'FAST PAPER',STANDARD_PAPER_ENTRY:'PAPER'};
const SETUP_NAMES={EARLY_ACCUMULATION:'Early Accumulation',MOMENTUM_BREAKOUT:'Momentum Breakout',SELL_ABSORPTION:'Sell Absorption / Recovery',FAST_PAPER_ENTRY:'Fast Momentum Paper Entry',STANDARD_PAPER_ENTRY:'Standard Paper Entry'};
const state={tokens:[],pipeline:{},quota:{},price:{}};
let selected=null,windowName='5s',search='',offline=false,renderedAt=0,loading=false,needRefresh=false,activeLane='launch';
const laneCache={launch:new Map(),subscription:new Map(),entry:new Map()};
let inspector=null;
const reduceMotion=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false;
function updateNumber(node,value){
 const next=String(value);
 if(node.textContent===next)return;
 const previous=node.textContent;
 node.textContent=next;
 if(previous!==''&&!reduceMotion&&node.animate&&node.isConnected){
  node.getAnimations?.().forEach(a=>a.cancel());
  node.animate([{opacity:.3,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],
   {duration:105,easing:'ease-out'});
 }
}
let priorEvents=null;
let lastActivityMessage='',activityHoldUntil=0;
function activityMessage(message){
 if(message===lastActivityMessage)return;
 lastActivityMessage=message;
 const node=$('activityFeed');if(!node)return;
 const time=new Date().toLocaleTimeString('en-US',{hour12:false});
 node.textContent='['+time+'] '+message;
 if(!reduceMotion&&node.animate&&node.isConnected)
  node.animate([{opacity:.25,transform:'translateY(2px)'},{opacity:1,transform:'translateY(0)'}],
   {duration:115,easing:'ease-out'});
}
function observeActivity(next){
 const tokens=next.tokens||[];
 const pins=new Set(tokens.filter(t=>Number.isFinite(t.entryPinnedAt)&&!t.entryDismissed).map(t=>t.mint));
 const signals=new Map(tokens.filter(t=>t.intelligence?.state).map(t=>[t.mint,t.intelligence.state]));
 const tracked=Number(next.subscriptions)||0,launches=Number(next.launches)||0,trades=Number(next.trades)||0;
 const event={pins,signals,launches,trades,tracked,connected:!!next.connected};
 if(!priorEvents){
  activityMessage((next.mode==='DEMO'?'SYNTHETIC DEMO · ':'')+
   (event.connected?'Live launch stream connected':'Waiting for live stream')+
   ' · '+tracked+' subscribed · '+pins.size+' pinned');
  priorEvents=event;return;
 }
 // Surface genuine signal transitions ahead of generic trade-message chatter.
 const priorities=['EXIT_WARNING','EXIT_ZONE_WATCH','MOMENTUM_WEAKENING','POTENTIAL_RUNNER','ENTRY_OPPORTUNITY'];
 const changed=tokens.filter(t=>{
  const status=t.intelligence?.state;
  return status&&status!==priorEvents.signals?.get(t.mint)&&priorities.includes(status);
 }).sort((a,b)=>priorities.indexOf(a.intelligence.state)-priorities.indexOf(b.intelligence.state));
 if(changed.length){
  const t=changed[0],label=SIGNAL_LABELS[t.intelligence.state]||t.intelligence.state;
  activityMessage(label+' · $'+(t.symbol||t.mint.slice(0,7))+' · '+
   (t.intelligence.reason||'new observed market signal'));
  activityHoldUntil=Date.now()+2300;
 }else if(Date.now()<activityHoldUntil){
  priorEvents=event;return;
 }else if([...pins].some(x=>!priorEvents.pins.has(x))){
  const mint=[...pins].find(x=>!priorEvents.pins.has(x)),t=tokens.find(x=>x.mint===mint);
  activityMessage('ENTRY PINNED · $'+(t?.symbol||mint.slice(0,7))+' · monitoring until dismissed');
 }else if(launches>priorEvents.launches){
  const amount=launches-priorEvents.launches;
  activityMessage('DISCOVERY · '+amount+' new token'+(amount===1?'':'s')+' detected');
 }else if(tracked!==priorEvents.tracked){
  activityMessage('SUBSCRIPTIONS · '+tracked+' active · '+pins.size+' pinned');
 }else if(trades>priorEvents.trades){
  activityMessage('TRADE FLOW · '+(trades-priorEvents.trades)+' received · '+trades+' this session');
 }else if(event.connected!==priorEvents.connected){
  activityMessage(event.connected?'Data connection restored':'Data connection interrupted');
 }
 priorEvents=event;
}
function imageUrls(source){
 const url=safeUrl(source);if(!url)return[];
 const urls=[url],parsed=new URL(url),idx=parsed.pathname.indexOf('/ipfs/');
 if(idx!==-1){
  const suffix=parsed.pathname.slice(idx)+parsed.search;
  for(const host of ['https://pump.mypinata.cloud','https://gateway.pinata.cloud','https://ipfs.io']){
   const alternate=host+suffix;if(!urls.includes(alternate))urls.push(alternate);
  }
 }
 return urls.slice(0,4);
}
function avatar(t,large=false){
 const div=e('div','avatar'+(large?' large':''));
 div.append(e('span','',(t.symbol||t.name||'?').charAt(0).toUpperCase()));
 const urls=imageUrls(t.image);if(urls.length){
  const img=document.createElement('img');img.alt=(t.name||'Token')+' token image';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
  let index=0;img.onerror=()=>{index++;if(index<urls.length)img.src=urls[index];else img.remove()};
  img.src=urls[0];div.append(img);
 }
 return div;
}
function stageClass(t){
 if(t.stage==='ENTRY_WATCH')return 'entry';
 if(t.stage==='REJECTED')return 'reject';
 if(t.stage==='MONITORING')return 'active';
 if(t.stage==='SAMPLING')return 'sample';
 return 'queued';
}
function flow(t){return t.market?.windows?.[windowName]||{}}
function makeCard(t,lane){
 const row=e('button','token-item'+(lane==='entry'?' entry-item':''));row.type='button';row.dataset.mint=t.mint;
 const top=e('div','token-row-top'),art=avatar(t),identity=e('div','token-identity'),name=e('div','token-name'),symbol=e('div','token-symbol'),ageLabel=e('div','token-age');
 identity.append(name,symbol);top.append(art,identity,ageLabel);
 const metrics=e('div','token-metrics');
 const cap=e('div'),capKey=e('span','key','EST. FDV'),capValue=e('b');
 cap.append(capKey,capValue);
 const activity=e('div'),activityKey=e('span','key','5S BUY / SELL'),activityValue=e('b');
 const flowBuy=e('span','positive animated-number','0'),flowSell=e('span','negative animated-number','0');
 activityValue.append(flowBuy,document.createTextNode(' / '),flowSell);
 activity.append(activityKey,activityValue);
 const score=e('div'),scoreKey=e('span','key','TOTAL BUY / SELL'),scoreValue=e('b','lifetime-value');
 const totalBuy=e('span','positive animated-number','0'),totalSell=e('span','negative animated-number','0');
 scoreValue.append(totalBuy,document.createTextNode(' / '),totalSell);
 score.append(scoreKey,scoreValue);metrics.append(cap,activity,score);
 const status=e('div','status-row'),tag=e('span','pill'),setupBadge=e('span','setup-label'),signalBadge=e('span','intelligence-badge'),other=e('span','status-secondary');status.append(tag,setupBadge,signalBadge,other);
 const reason=e('p','token-reason');
 const risk=e('div','risk-flag');
 const paperLine=e('div','paper-card-line');
 const bar=e('div','flow-track'),fill=e('span');bar.append(fill);
 row.append(top,metrics,status,reason,risk,paperLine,bar);
 row.onclick=()=>{selected=t.mint;inspector=null;render()};
 let root=row;
 if(lane==='entry'){
  const wrapper=e('div','entry-card-wrap'),dismiss=e('button','entry-dismiss','Dismiss ×');
  dismiss.type='button';dismiss.title='Dismiss from Entries and stop its live trade subscription';
  dismiss.setAttribute('aria-label','Dismiss '+(t.name||t.symbol||'token')+' from Entries');
  dismiss.onclick=event=>{event.stopPropagation();void dismissEntry(t.mint)};
  wrapper.append(row,dismiss);root=wrapper;
 }
 return {root,select:row,art,name,symbol,ageLabel,capValue,activityKey,activityValue,flowBuy,flowSell,totalBuy,totalSell,scoreValue,tag,setupBadge,signalBadge,other,reason,risk,paperLine,fill,lastImage:t.image||null};
}
function updateCard(ref,t,lane){
 ref.select.classList.toggle('selected',selected===t.mint);
 ref.select.setAttribute('aria-pressed',String(selected===t.mint));
 ref.name.textContent=t.name||'Unnamed token';
 ref.symbol.textContent='$'+(t.symbol||'—')+' · '+t.mint.slice(0,7)+'…';
 ref.ageLabel.textContent=age(t.launched);
 updateNumber(ref.capValue,t.capUsd!==null&&t.capUsd!==undefined?usd(t.capUsd):t.capSol!==null&&t.capSol!==undefined?num(t.capSol,2)+' SOL':'—');
 const m=flow(t),decision=t.decision||{},creator=decision.creator||{};
 ref.activityKey.textContent=windowName.toUpperCase()+' BUY / SELL';
 updateNumber(ref.flowBuy,String(m.buys??0));
 updateNumber(ref.flowSell,String(m.sells??0));
 const total=t.market?.totals||{};
 updateNumber(ref.totalBuy,num(total.buys??0,0));
 updateNumber(ref.totalSell,num(total.sells??0,0));
 ref.tag.className='pill '+stageClass(t);ref.tag.textContent=STATUS[t.stage]||t.stage||'PENDING';
 const firstSetup=t.firstSignal?.setupType,showSetup=lane==='entry'?
  firstSetup:t.decision?.setupType;
 ref.setupBadge.textContent=SETUP_LABELS[showSetup]||'';
 ref.setupBadge.hidden=!SETUP_LABELS[showSetup];
 const liveSignal=t.intelligence?.state||'';
 ref.signalBadge.textContent=SIGNAL_LABELS[liveSignal]||'';
 ref.signalBadge.hidden=!SIGNAL_LABELS[liveSignal];
 ref.signalBadge.dataset.signal=liveSignal;
 ref.other.textContent=t.tracking?
  (t.subscriptionStatus==='observed'?'● OBSERVED':'● CONFIRMED')+
   (t.coverage?.firstFiveSecondsUnobserved?' · LATE':'')+
   (t.coverage?.gaps?' · GAP':''):
  t.subscriptionStatus==='requested'?'◌ REQUESTED':
  t.subscriptionStatus==='retrying'?'↻ RETRY':
  t.subscriptionStatus==='waiting_capacity'?'⚠ NO SLOT':
  t.subscriptionStatus==='queued'?'◌ QUEUED':'○ IDLE';
 ref.reason.textContent=lane==='entry'?
  ((t.intelligence?.reason||t.entryStatus||'PINNED')+' · FIRST ALERT '+
   (t.firstSignal?.capUsd!=null?usd(t.firstSignal.capUsd):'not recorded')):
  liveSignal==='POTENTIAL_RUNNER'?t.intelligence.reason:
  (t.decisionReason||'Awaiting assessment');
 const directSales=creator.sells||0;
 ref.risk.hidden=directSales===0&&!(decision.early?.wallets>=4);
 ref.risk.textContent=directSales>0?'⚠ Creator wallet sold '+directSales+' time(s) · '+(creator.absorbed?'post-sale buys observed':'post-sale demand unconfirmed'):
  decision.early?.wallets>=4?'⚠ '+decision.early.wallets+' early buying wallets · ownership not verified':'';
 const paper=t.paper;
 const diagnostic=t.paperDiagnostic;
 const firstAlert=t.firstAlert;
 ref.paperLine.hidden=!paper&&!diagnostic&&!firstAlert;
 if(paper){
  const pnl=paper.realizedProxyPnlUsd??0;
  const label=paper.status==='PENDING_ENTRY'?'SIM ENTRY PENDING':
   paper.status==='OPEN'?'SIM OPEN'+(paper.remainingFraction<.999?' · PARTIAL TP':''):
   paper.status==='CLOSED'?'SIM CLOSED':
   paper.status==='CANCELLED'?'SIM CANCELLED':'SIM UNRESOLVED';
  const exitInfo=paper.status==='CLOSED'?
   ' · EXIT '+(paper.lastExitObservedFdvUsd?usd(paper.lastExitObservedFdvUsd):'—')+
   ' ('+(paper.lastExitReason||'UNKNOWN').replaceAll('_',' ')+')':'';
  const markInfo=paper.status==='CLOSED'&&paper.lastExitObservedFdvUsd&&
   Number.isFinite(t.capUsd)?
   ' · NOW '+usd(t.capUsd):'';
  const exitWait=paper.pendingExit?' · EXIT PENDING '+paper.pendingExit.reason.replaceAll('_',' '):'';
  const recovery=paper.status==='CLOSED'?' · POST EXIT PEAK '+usd(paper.postExitPeakObservedFdvUsd)+
   (paper.postExitMonitorStatus==='RECOVERY_CANDIDATE'?' · RECOVERY WATCH':''):'';
  const pendingTime=paper.status==='PENDING_ENTRY'&&paper.signalAt?
   ' · CONFIRM '+num(Math.min(paper.confirmationMs||3000,Math.max(0,Date.now()-paper.signalAt))/1000,1)+
   '/'+num((paper.confirmationMs||3000)/1000,1)+'S':'';
  ref.paperLine.textContent='PAPER ONLY · '+(paper.route==='FAST_VOLUME'?'FAST VOLUME · ':'')+label+
   (paper.entryFdvUsd?' · ENTRY '+usd(paper.entryFdvUsd):'')+pendingTime+exitWait+recovery+
   (paper.status==='OPEN'||paper.status==='CLOSED'?
    ' · PROXY P&L '+(pnl>=0?'+':'')+usd(pnl):'')+exitInfo+markInfo;
  ref.paperLine.dataset.status=paper.status;
  ref.paperLine.dataset.positive=pnl>=0?'yes':'no';
 }else if(diagnostic){
  const normal=diagnostic.normalFailures?.[0]||'NO ELIGIBLE BUYING SETUP';
  const fast=diagnostic.fastFailures?.[0]||'NO FAST VOLUME SETUP';
  const noChase=diagnostic.normalFailures?.includes('FDV_ABOVE_ENTRY_BAND')||
   diagnostic.fastFailures?.includes('FAST_FDV_OUTSIDE_ENTRY_BAND')&&
    diagnostic.fdvUsd>=(state?.paper?.entryRange?.[1]??8500);
  ref.paperLine.textContent='WATCH ONLY · NO PAPER BUY · '+
   (noChase?'ABOVE ENTRY BAND / NO CHASE · ':'')+
   'STANDARD '+normal.replaceAll('_',' ')+
   ' · FAST '+fast.replaceAll('_',' ');
  ref.paperLine.dataset.status='NO_TRADE';
  ref.paperLine.dataset.positive='unknown';
 }
 if(firstAlert){
  const p=firstAlert,realized=p.realizedProxyPnlUsd??0;
  const exit=p.exits?.at(-1);
  const exitLabel=p.pendingExit?' · EXIT QUEUED '+p.pendingExit.reason.replaceAll('_',' '):
   exit?' · EXIT '+usd(exit.observedFdvUsd)+' ('+exit.reason.replaceAll('_',' ')+')':'';
  const alertLabel='FIRST ALERT SIM '+p.status+
   ' · ALERT '+usd(p.alertFdvUsd)+
   (p.entryFdvUsd?' · ENTRY '+usd(p.entryFdvUsd):'')+
   (p.status==='CLOSED'?' · P&L '+(realized>=0?'+':'')+usd(realized):'')+
   exitLabel;
  ref.paperLine.textContent=alertLabel+(ref.paperLine.textContent?
   ' | '+ref.paperLine.textContent:'');
  if(!paper){
   ref.paperLine.dataset.status=p.status;
   ref.paperLine.dataset.positive=p.status==='CLOSED'?
    (realized>=0?'yes':'no'):'unknown';
  }
 }
 const share=m.buyShare??0;ref.fill.style.width=Math.min(100,Math.max(0,share*100))+'%';
 if(ref.lastImage!==(t.image||null)){const art=avatar(t);ref.art.replaceWith(art);ref.art=art;ref.lastImage=t.image||null}
 ref.root.title=(t.name||'Token')+' · '+(t.intelligence?.reason||t.decisionReason||'')+' · '+(t.tracking?'Active subscription':'Not currently subscribed');
}
// Preserve row DOM nodes while the stream updates; clearing the container every
// refresh interrupts the browser's wheel scrolling and scroll anchoring.
// Keep stable DOM nodes: preserving scroll position is essential during live updates.
// Only animate an actual arrival/removal, not each new trade.
function drawLane(kind,id,emptyId,tokens){
 const cache=laneCache[kind],scroll=$(id);
 let cursor=scroll.firstElementChild;
 const wanted=new Set(tokens.map(t=>t.mint));
 let newAnimations=0;
 for(const t of tokens){
  let ref=cache.get(t.mint);
  const isNew=!ref;
  if(!ref){ref=makeCard(t,kind);cache.set(t.mint,ref)}
  if(ref.exitTimer){clearTimeout(ref.exitTimer);ref.exitTimer=null}
  ref.root.classList.remove('leaving');
  delete ref.root.dataset.leaving;
  updateCard(ref,t,kind);
  while(cursor?.dataset.leaving==='1')cursor=cursor.nextElementSibling;
  if(cursor!==ref.root)scroll.insertBefore(ref.root,cursor);
  cursor=ref.root.nextElementSibling;
  if(isNew&&!reduceMotion&&newAnimations++<9){
   ref.root.classList.add('appearing');
   setTimeout(()=>ref.root.classList.remove('appearing'),120);
  }
 }
 for(const [mint,ref] of cache){
  if(wanted.has(mint)||ref.exitTimer)continue;
  if(ref.root.parentElement!==scroll){cache.delete(mint);continue}
  if(reduceMotion){ref.root.remove();cache.delete(mint);continue}
  ref.root.classList.add('leaving');
  ref.root.dataset.leaving='1';
  ref.exitTimer=setTimeout(()=>{
   if(cache.get(mint)!==ref)return;
   ref.root.remove();cache.delete(mint);
  },95);
 }
 $(emptyId).hidden=tokens.length>0;
}
async function dismissEntry(mint){
 const token=state.tokens?.find(t=>t.mint===mint);
 if(!token||!Number.isFinite(token.entryPinnedAt))return;
 if(!window.confirm('Dismiss '+(token.name||token.symbol||'this token')+
  ' from Entries and stop its long-term trade subscription?'))return;
 try{
  const response=await fetch('/api/entries/dismiss',{
   method:'POST',headers:{'Content-Type':'application/json','X-Meme-Radar-Action':'dismiss-entry'},
   body:JSON.stringify({mint})
  });
  if(!response.ok){
   const body=await response.json().catch(()=>({}));
   throw Error(body.error||('HTTP '+response.status));
  }
  token.entryPinnedAt=null;token.entryDismissed=true;
  token.stage='EXPIRED';token.tracking=false;
  token.decisionReason='Manually dismissed from Entries; live subscription stopped';
  if(selected===mint)inspector=null;
  render();await refresh();
 }catch(error){
  window.alert('Could not dismiss entry: '+String(error?.message||error));
 }
}
function kv(parent,label,value,cls=''){
 const row=e('div','kv');row.append(e('span','',label),e('strong',cls,value));parent.append(row);return row.lastChild;
}
function addLinks(parent,links){
 parent.replaceChildren();
 for(const[k,url]of Object.entries(links||{})){const href=safeUrl(url);if(!href)continue;
  const a=e('a','',k.toUpperCase()+' ↗');a.href=href;a.rel='noopener noreferrer';a.target='_blank';parent.append(a)}
 if(!parent.childNodes.length)parent.append(e('span','detail-muted','No links found'));
}
function renderChart(parent,ticks){
 parent.replaceChildren();
 const xs=(ticks||[]).filter(t=>Number.isFinite(t.capSol));
 if(xs.length<2){parent.append(e('div','chart-empty','Collecting observed valuation ticks…'));return}
 const W=440,H=126,margin=9,lo=Math.min(...xs.map(v=>v.capSol)),hi=Math.max(...xs.map(v=>v.capSol)),delta=Math.max(.000001,hi-lo),start=xs[0].at,end=xs.at(-1).at,duration=Math.max(1,end-start);
 const points=xs.map(t=>[margin+(t.at-start)/duration*(W-2*margin),margin+(hi-t.capSol)/delta*(H-2*margin)]);
 const path=points.map(([x,y],i)=>(i?'L':'M')+x.toFixed(2)+','+y.toFixed(2)).join(' ');
 const color=xs.at(-1).capSol>=xs[0].capSol?'#75deb7':'#ef929e';
 const image=svg('svg',{viewBox:'0 0 '+W+' '+H,role:'img','aria-label':'Observed fully diluted valuation ticks (SOL)'});
 for(let i=1;i<=3;i++)image.append(svg('line',{x1:margin,y1:i*H/4,x2:W-margin,y2:i*H/4,stroke:'#434055','stroke-dasharray':'3 6','stroke-width':'.8'}));
 image.append(svg('path',{d:path,fill:'none',stroke:color,'stroke-width':2.4,'stroke-linecap':'round','stroke-linejoin':'round'}));
 image.append(svg('circle',{cx:points.at(-1)[0],cy:points.at(-1)[1],r:4,fill:color}));
 parent.append(image);
}
function makeInspector(t){
 const grid=e('div','detail-grid');
 const overview=e('section','detail-section'),hero=e('div','detail-hero'),imageBox=e('div'),copy=e('div'),name=e('h4'),mint=e('p');
 imageBox.append(avatar(t,true));copy.append(name,mint);hero.append(imageBox,copy);overview.append(hero);
 const description=e('p','detail-description');overview.append(description);
 overview.append(e('div','detail-label','SUBSCRIPTION DECISION'));
 const decisionPanel=e('div','reason-panel');overview.append(decisionPanel);
 overview.append(e('div','detail-label','FAST 3-SECOND ENTRY / EXIT SIGNAL · RESEARCH ONLY'));
 const liveSignalPanel=e('div','fast-signal-panel');
 const liveSignalStatus=e('strong','fast-signal-state','COLLECTING');
 const liveSignalText=e('p','detail-muted','Requires confirmed recent trades');
 const liveSignalMetrics=e('div','fast-signal-metrics');
 liveSignalPanel.append(liveSignalStatus,liveSignalText,liveSignalMetrics);
 overview.append(liveSignalPanel);
 overview.append(e('div','detail-label','AUTOMATED PAPER POSITION · NO LIVE ORDERS'));
 const paperPanel=e('section','paper-detail-panel');
 const paperHeading=e('strong','paper-detail-heading','NO SIMULATED POSITION');
 const paperDescription=e('p','detail-muted','Waiting for first qualifying volume signal');
 const paperDetails=e('div','paper-detail-stats');
 const paperExits=e('div','paper-exits');
 paperPanel.append(paperHeading,paperDescription,paperDetails,paperExits);
 overview.append(paperPanel);
 overview.append(e('div','detail-label','EARLY MOMENTUM FAILURE · SHADOW ONLY'));
 const shadowPanel=e('div','reason-panel','Shadow comparison starts with the next observed paper entry.');
 overview.append(shadowPanel);
 const warnings=e('div','warning-panel');overview.append(warnings);
 overview.append(e('div','detail-label','CREATOR-DECLARED LINKS · UNVERIFIED'));
 const links=e('div','links');overview.append(links);
 overview.append(e('div','detail-label','VERIFIED SOCIAL REFERENCES'));
 const social=e('div','links'),socialText=e('p','detail-muted');overview.append(social,socialText);
 const metrics=e('section','detail-section');metrics.append(e('div','detail-label','OBSERVED VALUATION'));
 const fdv=e('div','detail-fdv');metrics.append(fdv);
 const plot=e('div','detail-chart'),chart=e('div');plot.append(chart,e('small','','UP TO 5 MINUTES OF OBSERVED FDV TICKS · NOT CONTINUOUS HISTORICAL DATA'));metrics.append(plot);
 metrics.append(e('div','detail-label','MARKET FLOW · SELECTED WINDOW'));
 const statGrid=e('div','stat-grid'),widgets={};
 for(const [key,label]of [['buys','BUY TRADES'],['sells','SELL TRADES'],['buyers','BUYING WALLETS'],['volume','NET SOL FLOW']]){
  const block=e('div','mini-stat'),heading=e('label','',label),value=e('strong');widgets[key]=value;
  block.append(heading,value);statGrid.append(block);
 }
 metrics.append(statGrid);
 metrics.append(e('div','detail-label','ACCUMULATING TOTALS · SINCE FIRST OBSERVED TRADE'));
 metrics.append(e('div','section-subtitle','These totals do not reset when the selected 1s–5m window rolls over.'));
 const lifetimeGrid=e('div','stat-grid'),totals={};
 for(const [key,label] of [['buys','TOTAL BUYS'],['sells','TOTAL SELLS'],['buyers','DISTINCT BUYER WALLETS'],['sol','OBSERVED SOL VOLUME']]){
  const block=e('div','mini-stat'),heading=e('label','',label),value=e('strong');
  totals[key]=value;block.append(heading,value);lifetimeGrid.append(block);
 }
 metrics.append(lifetimeGrid);
 const lifetimeNote=e('p','detail-muted');metrics.append(lifetimeNote);
 const risks=e('section','detail-section');risks.append(e('div','detail-label','DEVELOPER & EARLY BUYER ANALYSIS'));
 const facts={};
 for(const[key,label]of [['creator','Creator wallet'],['sales','Direct creator sells'],['absorbed','Post-sale buy response'],['early','Early buying cohort'],['ownership','Linked-wallet ownership'],['score','Flow strength score'],['last','Last received trade'],['state','Monitoring state'],['metadata','Metadata status'],
  ['firstSignal','First qualifying setup'],['firstPrice','First alert FDV'],['startLag','Launch → first confirmation'],['firstWindow','First five seconds'],['gaps','Subscription interruptions'],['timeouts','Unconfirmed requests']]){
  facts[key]=kv(risks,label,'—');
 }
 risks.append(e('div','detail-label','ENTRY WATCH RULES'));
 const entryText=e('div','reason-panel');risks.append(entryText);
 const dismissButton=e('button','entry-dismiss-detail','Dismiss from Entries · stop subscription');
 dismissButton.type='button';
 dismissButton.onclick=()=>{void dismissEntry(t.mint)};
 overview.append(dismissButton);
 const source=e('div','links');addLinks(source,{ 'pump.fun': 'https://pump.fun/coin/'+encodeURIComponent(t.mint)});
 const replayLink=e('a','recording-link','REPLAY OBSERVED HISTORY ↗');
 replayLink.target='_blank';replayLink.rel='noopener noreferrer';
 replayLink.href='/api/replay?mint='+encodeURIComponent(t.mint);
 source.append(replayLink);risks.append(source);
 const compare=e('section','strategy-compare');
 compare.append(e('div','detail-label','SIX STRATEGIES · INDEPENDENT PAPER RESULTS · NO LIVE ORDERS'));
 const strategyCards={};
 const compareCards=e('div','strategy-cards');
 for(const [key,name,note]of [
  ['primary','PRIMARY PAPER','Confirmed momentum + target/stop rules'],
  ['momentum','MOMENTUM SHADOW','Same paper entry; optional early exit'],
  ['firstAlert','FIRST ALERT','Next trade after alert; sell or below-entry exit'],
  ['runnerHold','RUNNER HOLD','Same First Alert entry; protective and flow-aware exits'],
  ['firstRunner','FIRST RUNNER','First confirmed runner signal; next observed trade'],
  ['earlyCap','EARLY CAP SNIPER','$3K–$4K entry, $8K target, 15% stop']
 ]){
  const surface=e('div','strategy-card'),heading=e('div','strategy-card-heading',name);
  const status=e('div','strategy-card-status','NO TRADE');
  const pnl=e('strong','strategy-card-pnl','—');
  const detail=e('div','strategy-card-detail','No observed entry yet');
  const hint=e('div','strategy-card-hint',note);
  surface.append(heading,status,pnl,detail,hint);compareCards.append(surface);
  strategyCards[key]={surface,status,pnl,detail};
 }
 compare.append(compareCards);
 grid.append(compare,overview,metrics,risks);
 $('detail').replaceChildren(grid);
 return {mint:t.mint,imageBox,name,mintEl:mint,description,decisionPanel,warnings,links,social,socialText,fdv,chart,widgets,totals,lifetimeNote,facts,entryText,dismissButton,replayLink,liveSignalPanel,liveSignalStatus,liveSignalText,liveSignalMetrics,paperPanel,paperHeading,paperDescription,paperDetails,paperExits,shadowPanel,strategyCards,lastImage:t.image||null,linksHash:null,evidenceHash:null,chartHash:null};
}
function updateInspector(t){
 if(!inspector||inspector.mint!==t.mint)inspector=makeInspector(t);
 const o=inspector,d=t.decision||{},cr=d.creator||{},early=d.early||{},m=flow(t),total=t.market?.totals||{};
 o.name.textContent=t.name||'Unnamed';
 o.mintEl.textContent='$'+(t.symbol||'—')+' · '+t.mint;
 o.description.textContent=t.description||'No description available.';
 if(o.lastImage!==(t.image||null)){o.lastImage=t.image||null;o.imageBox.replaceChildren(avatar(t,true))}
 o.decisionPanel.textContent=(t.entryPinnedAt!==null?(t.entryStatus||'PINNED ENTRY'):STATUS[t.stage]||t.stage)+
  ': '+(t.decisionReason||'Pending decision');
 const intel=t.intelligence||{},metrics=intel.metrics||{},liveState=intel.state||'SCANNING';
 o.liveSignalPanel.dataset.signal=liveState;
 o.liveSignalStatus.textContent=SIGNAL_LABELS[liveState]||liveState.replaceAll('_',' ');
 o.liveSignalText.textContent=intel.reason||'Waiting for confirmed recent trades';
 const displayVol=x=>Number.isFinite(x)?num(x,3)+' SOL':'—';
 o.liveSignalMetrics.textContent='CURRENT 3S BUY '+displayVol(metrics.buySol3s)+
  '  ·  PREVIOUS 3S BUY '+displayVol(metrics.buySolPrevious3s)+
  '  ·  DISTINCT BUYERS '+num(metrics.uniqueBuyers3s??0,0)+
  '  ·  CURRENT 3S SELL '+displayVol(metrics.sellSol3s);
 const paper=t.paper;
 const diag=t.paperDiagnostic;
 o.paperPanel.dataset.status=paper?.status||(diag?'NO_TRADE':'NONE');
 o.paperHeading.textContent=paper?'PAPER '+paper.status+
  (paper.route==='FAST_VOLUME'?' · FAST VOLUME':' · STANDARD'):
  diag?'WATCHLIST ONLY · NO PAPER TRADE':'NO PAPER POSITION YET';
 o.paperDescription.textContent=paper?.reason||
  (diag?'Secondary engine checks: '+diag.status.replaceAll('_',' ')+
   '. '+(diag.normalFailures?.includes('FDV_ABOVE_ENTRY_BAND')?
    'Observed FDV exceeded the configured paper-entry band before qualification. No automatic chase or re-entry. ':
    '')+'The watchlist promotion is independent of simulated entry qualification.':
   'Normal route uses ~3s; stronger fast-volume candidates can qualify sooner if confirmed by subsequent real trades. No live orders.');
 if(paper){
  const confirmedTime=paper.signalAt&&paper.status==='PENDING_ENTRY'?
   ' · TIMED CONFIRM '+num(Math.min(paper.confirmationMs||3000,
    Math.max(0,Date.now()-paper.signalAt))/1000,1)+'/'+
    num((paper.confirmationMs||3000)/1000,1)+'S':'';
  const lastExit=paper.lastExitReason?
   ' · LAST EXIT '+paper.lastExitReason.replaceAll('_',' ')+
   ' @ '+(paper.lastExitObservedFdvUsd?usd(paper.lastExitObservedFdvUsd):'—'):'';
  const pendingExit=paper.pendingExit?' · PENDING EXIT '+paper.pendingExit.reason.replaceAll('_',' '):'';
  const observedPeak=paper.status==='CLOSED'&&paper.postExitPeakObservedFdvUsd?
   ' · POST-EXIT OBSERVED PEAK '+usd(paper.postExitPeakObservedFdvUsd)+
   ' · LOW '+usd(paper.postExitTroughObservedFdvUsd)+
   ' · '+(paper.postExitMonitorStatus||'WATCHING'):'';
  const postExit=paper.status==='CLOSED'&&paper.lastExitObservedFdvUsd&&
   Number.isFinite(t.capUsd)?
   ' · CURRENT OBSERVED FDV '+usd(t.capUsd)+
   ' ('+num(100*(t.capUsd/paper.lastExitObservedFdvUsd-1),1)+'% AFTER SIM EXIT)':'';
  o.paperDetails.textContent='SIGNAL '+(paper.entrySignalFdvUsd?usd(paper.entrySignalFdvUsd):'—')+confirmedTime+
   ' · PAPER ENTRY '+(paper.entryFdvUsd?usd(paper.entryFdvUsd):'PENDING')+
   ' · MARK '+(paper.observedFdvUsd?usd(paper.observedFdvUsd):'—')+
   ' · TARGETS '+usd(paper.targets?.[0]??10000)+' / '+usd(paper.targets?.[1]??15000)+
   ' · REMAINING '+num((paper.remainingFraction??0)*100,0)+'%'+lastExit+pendingExit+postExit+observedPeak+
   (paper.monitoring?.status==='INTERRUPTED'?
    ' · STOP MONITORING INTERRUPTED':paper.monitoring?.status==='ENDED_UNRESOLVED'?
    ' · UNSOLD · MONITORING ENDED':'')+
   ' · REALIZED PROXY '+(paper.realizedProxyPnlUsd>=0?'+':'')+
    usd(paper.realizedProxyPnlUsd??0)+
   (paper.unrealizedProxyPnlUsd!=null?
    ' · UNREALIZED PROXY '+(paper.unrealizedProxyPnlUsd>=0?'+':'')+usd(paper.unrealizedProxyPnlUsd):'');
  o.paperExits.replaceChildren(...(paper.exits||[]).map(x=>{
   const trigger=Number.isFinite(x.triggerFdvUsd)&&Number.isFinite(x.observedFdvUsd)?
    ' · SIGNAL '+usd(x.triggerFdvUsd)+' → FILL '+usd(x.observedFdvUsd)+
    ' ('+num((x.observedFdvUsd/x.triggerFdvUsd-1)*100,1)+'%, '+num(x.waitMs,0)+'ms)':
    ' · legacy exit: decision-to-fill gap unavailable';
   return e('div','paper-exit-row',x.reason+' · '+num(x.fraction*100,0)+'% @ '+
    usd(x.observedFdvUsd)+' FDV · PROXY '+(x.proxyPnlUsd>=0?'+':'')+
    usd(x.proxyPnlUsd)+trigger+
   (x.coverageGapAfterTrigger?' · GAP BETWEEN TRIGGER AND OBSERVED FILL':''));
  }));
  const evidence=paper.entryEvidence;
  if(evidence)o.paperDetails.textContent+=' · ENTRY FLOW 3S '+num(evidence.buySol3s,2)+
   ' SOL / '+num(evidence.uniqueBuyers3s,0)+' BUYERS · PEAK POST EXIT '+
   usd(paper.postExitPeakObservedFdvUsd);
  if(paper.postExitTrackingCoverage==='LEGACY_PARTIAL')
   o.paperDetails.textContent+=' · LEGACY POST-EXIT HISTORY PARTIAL (EARLIER LOWS UNKNOWN)';
  if(paper.execution?.status==='UNVERIFIED')
   o.paperDetails.textContent+=' · EXECUTION UNVERIFIED (FDV PROXY ONLY)';
  if(paper.execution?.status==='MODEL_ONLY')
   o.paperDetails.textContent+=' · HYPOTHETICAL POOL MODEL '+usd(paper.execution.modeledRealizedPnlUsd)+
    ' · STRESS '+usd(paper.execution.stressRealizedPnlUsd)+' · NOT A VERIFIED SALE';
 }else if(diag){
  o.paperDetails.textContent='FDV '+(diag.fdvUsd!=null?usd(diag.fdvUsd):'—')+
   ' · LAST CHECK '+new Date(diag.at).toLocaleTimeString()+
   ' · 5S BUY '+(diag.buySol5s??'—')+' SOL · 5S SELL '+(diag.sellSol5s??'—')+
   ' SOL · STANDARD FAILED: '+(diag.normalFailures?.join(', ')||'none')+
   ' · FAST FAILED: '+(diag.fastFailures?.join(', ')||'none')+
   ' · Missing live coverage can prevent a paper entry.';
  o.paperExits.replaceChildren();
 }else{o.paperDetails.textContent='Research-only simulator · $100 default paper stake · no live trade execution';o.paperExits.replaceChildren()}
 const shadow=t.shadow;
 if(shadow){
  const diff=paper?.status==='CLOSED'&&shadow.status==='CLOSED'?
   ' · SHADOW MINUS PAPER '+(shadow.realizedProxyPnlUsd-paper.realizedProxyPnlUsd>=0?'+':'')+
   usd(shadow.realizedProxyPnlUsd-paper.realizedProxyPnlUsd):' · PAIR NOT YET CLOSED';
  o.shadowPanel.textContent='RESEARCH ONLY · '+shadow.status+
   ' · PROXY '+(shadow.realizedProxyPnlUsd>=0?'+':'')+
   usd(shadow.realizedProxyPnlUsd)+
   ' · WEAK-FLOW SAMPLES '+(shadow.momentumFailureSamples??0)+
   ' · LAST EXIT '+(shadow.lastExitReason||'NONE').replaceAll('_',' ')+diff+
   ' · SAME ENTRY, SAME NEXT-TRADE EXECUTION · NO ORDERS';
 }else o.shadowPanel.textContent='No shadow trade for this token. Historical paper entries are intentionally not backfilled.';
 function renderStrategy(key,position){
  const card=o.strategyCards[key];
  const quality=position?.execution??null;
  const qualityStatus=quality?.status??'LEGACY_UNASSESSED';
  card.status.textContent=(position?.status||'NO TRADE')+
   (position?' · EXECUTION '+qualityStatus.replaceAll('_',' '):'');
  card.surface.dataset.status=position?.status||'NONE';
  const pnl=position?.realizedProxyPnlUsd;
  const hasRealized=position?.status==='CLOSED'&&Number.isFinite(pnl);
  card.pnl.textContent=hasRealized?'PROXY '+(pnl>=0?'+':'')+usd(pnl):
   position?.status==='OPEN'&&Number.isFinite(position?.unrealizedProxyPnlUsd)?
    'UNREALIZED '+(position.unrealizedProxyPnlUsd>=0?'+':'')+
    usd(position.unrealizedProxyPnlUsd):'—';
  card.pnl.dataset.positive=hasRealized?(pnl>=0?'yes':'no'):'unknown';
  if(!position){card.detail.textContent='No qualifying observed entry';return}
  const entry=position.entryFdvUsd;
  const exit=position.exits?.at(-1);
  const trigger=position.pendingExit||exit;
  const bits=[
   'ENTRY '+(Number.isFinite(entry)?usd(entry):'AWAITING NEXT TRADE'),
   position.alertFdvUsd!=null?(key==='firstRunner'?'FIRST RUNNER SIGNAL ':'ALERT ')+usd(position.alertFdvUsd):null,
   exit?'EXIT '+usd(exit.observedFdvUsd):null,
   trigger?'RULE '+(trigger.reason||'').replaceAll('_',' '):null,
   exit&&Number.isFinite(exit.triggerFdvUsd)?
    'TRIGGER '+usd(exit.triggerFdvUsd)+' → NEXT '+usd(exit.observedFdvUsd)+
    ' · '+num(exit.waitMs,0)+'ms':null,
   position.status==='OPEN'&&!position.pendingExit?'AWAITING SELL / STOP':null,
   position.pendingExit?'WAITING FOR NEXT OBSERVED FILL PROXY':null,
   key==='runnerHold'?'IGNORED SMALL SELLS '+num(position.ignoredSmallSells??0,0):null,
   key==='runnerHold'&&position.peakObservedFdvUsd?'PEAK '+usd(position.peakObservedFdvUsd):null,
   position.monitoring?.status==='INTERRUPTED'?
    'MONITORING INTERRUPTED · STOP CANNOT BE OBSERVED':null,
   position.monitoring?.status==='ENDED_UNRESOLVED'?
    'MONITORING ENDED · UNSOLD PAPER POSITION':null,
   position.monitoring?.status==='OBSERVING'?
    'LIVE TRADE OBSERVATIONS · NOT EXECUTABLE GUARANTEE':null,
   position.monitoring?.gaps>0?
    'HISTORICAL COVERAGE GAPS '+position.monitoring.gaps:null,
   exit?.coverageGapAfterTrigger?
    'TRIGGER-TO-FILL COVERAGE GAP · EXIT NOT CONTIGUOUS':null,
   quality?.status==='MODEL_ONLY'&&Number.isFinite(quality.modeledRealizedPnlUsd)?
    'POOL MODEL (NOT VERIFIED) '+(quality.modeledRealizedPnlUsd>=0?'+':'')+
     usd(quality.modeledRealizedPnlUsd):null,
   quality?.status==='MODEL_ONLY'&&Number.isFinite(quality.stressRealizedPnlUsd)?
    'STRESS SCENARIO '+(quality.stressRealizedPnlUsd>=0?'+':'')+
     usd(quality.stressRealizedPnlUsd):null,
   quality?.status==='UNVERIFIED'?'EXECUTION UNVERIFIED · NO ADJUSTED P&L':null,
   quality?.status==='LEGACY_UNASSESSED'?'HISTORICAL EXECUTION NOT BACKFILLED':null,
   quality?.tinyReferenceExitCount?'TINY REFERENCE TRADES '+quality.tinyReferenceExitCount:null,
   exit?.execution?.reason&&exit.execution.status!=='MODEL_ONLY'?
    'EXIT EVIDENCE '+exit.execution.reason.replaceAll('_',' '):null
  ].filter(Boolean);
  card.detail.textContent=bits.join(' · ');
 }
 renderStrategy('primary',paper);
 renderStrategy('momentum',shadow);
 renderStrategy('firstAlert',t.firstAlert);
 renderStrategy('runnerHold',t.runnerHold);
 renderStrategy('firstRunner',t.firstRunner);
 renderStrategy('earlyCap',t.earlyCap);
 o.dismissButton.hidden=!Number.isFinite(t.entryPinnedAt);
 o.dismissButton.disabled=!Number.isFinite(t.entryPinnedAt);
 o.replayLink.hidden=!state.journal?.enabled;
 o.warnings.hidden=!d.warnings?.length;o.warnings.textContent=d.warnings?.join(' · ')||'';
 o.fdv.replaceChildren(document.createTextNode(t.capUsd!==null&&t.capUsd!==undefined?usd(t.capUsd):'—'),e('small','',t.capSol!==null&&t.capSol!==undefined?' · '+num(t.capSol,3)+' SOL FDV':' · FDV unavailable'));
 const ticks=t.market?.chart||[],sig=ticks.length?ticks.length+'-'+ticks.at(-1).at+'-'+ticks.at(-1).capSol:'none';
 if(sig!==o.chartHash){o.chartHash=sig;renderChart(o.chart,ticks)}
 updateNumber(o.widgets.buys,num(m.buys??0,0));updateNumber(o.widgets.sells,num(m.sells??0,0));
 updateNumber(o.widgets.buyers,num(m.buyers??0,0));
 o.widgets.volume.textContent=m.buySol===null||m.sellSol===null||m.buySol===undefined||m.sellSol===undefined?'—':
  ((m.buySol-m.sellSol>=0?'+':'')+num(m.buySol-m.sellSol,3)+' SOL');
 o.widgets.volume.className=m.buySol!==undefined&&m.sellSol!==undefined&&m.buySol!==null&&m.sellSol!==null?
 (m.buySol>=m.sellSol?'positive':'negative'):'';
 updateNumber(o.totals.buys,num(total.buys??0,0));
 updateNumber(o.totals.sells,num(total.sells??0,0));
 updateNumber(o.totals.buyers,(total.buyersTruncated?'≥':'')+num(total.buyers??0,0));
 updateNumber(o.totals.sol,total.totalSol===null||total.totalSol===undefined?'—':num(total.totalSol,4)+' SOL');
 o.lifetimeNote.textContent=
  'Observed trade coverage only · '+num(total.knownVolumeEvents??0,0)+' volume-bearing events · '+
  num(total.missingVolumeEvents??0,0)+' events missing SOL amount. '+
  (total.firstObservedAt?'First observation '+new Date(total.firstObservedAt).toLocaleTimeString()+'. ':'')+
  'Trades missed before subscription or during disconnections cannot be reconstructed here.';
 o.facts.creator.textContent=cr.wallet?cr.wallet.slice(0,8)+'…'+cr.wallet.slice(-5):'Unknown';
 o.facts.sales.textContent=(cr.sells||0)+' observed · '+num(cr.sellSol||0,3)+' SOL';
 o.facts.absorbed.textContent=cr.sells>0?(cr.absorbed?'Buying observed after sale':'Not yet confirmed'):'Not applicable';
 o.facts.early.textContent=(early.wallets||0)+' wallets · '+num(early.buySol||0,3)+' SOL observed';
 o.facts.ownership.textContent='Unverified — funding/transfer tracing needed';
 o.facts.score.textContent=(d.strength??0)+'/100 · heuristic';
 o.facts.last.textContent=ago(t.market?.lastTradeAt);
 o.facts.state.textContent=t.tracking?(t.subscriptionStatus==='observed'?'CONFIRMED · TRADES OBSERVED':'CONFIRMED · AWAITING TRADES'):t.subscriptionStatus==='requested'?'SUBSCRIPTION REQUESTED':'NO ACTIVE SUBSCRIPTION';
 o.facts.metadata.textContent=t.metadata||'Pending';
 const coverage=t.coverage||{},original=t.firstSignal||null;
 o.facts.firstSignal.textContent=SETUP_NAMES[original?.setupType]||'Not recorded (older pin or no entry)';
 o.facts.firstPrice.textContent=original?.capUsd!=null?usd(original.capUsd):'Not recorded';
 o.facts.startLag.textContent=coverage.launchToConfirmationMs==null?'Not confirmed':
  (coverage.launchToConfirmationMs/1000).toFixed(2)+'s after detected launch';
 o.facts.firstWindow.textContent=coverage.firstFiveSecondsUnobserved===null?
  'Unknown / no confirmation':coverage.firstFiveSecondsUnobserved?
  'Not fully observed (late subscription)':'Subscribed within 5s (earlier buys may still be missed)';
 o.facts.gaps.textContent=num(coverage.gaps??0,0);
 o.facts.timeouts.textContent=num(coverage.confirmationTimeouts??0,0);
 const zone=usd(state.rules?.entryMinUsd??9000)+'–'+usd(state.rules?.entryMaxUsd??10000);
 o.entryText.textContent=Number.isFinite(t.entryPinnedAt)?
  ('Pinned '+new Date(t.entryPinnedAt).toLocaleString()+
   '. This token remains in Entries and receives highest subscription priority until dismissed. '+
   (liveState==='EXIT_WARNING'?'WARNING: heavy sell-side risk observed; consider liquidity and exposure. ':
    liveState==='MOMENTUM_WEAKENING'?'WARNING: 3-second volume has weakened. ':
    liveState==='EXIT_ZONE_WATCH'?'Observed preferred $10K–$11K exit-watch valuation zone; execution is unverified. ':
    t.entryStatus==='RISK ALERT'?'WARNING: elevated loss/selling risk detected. ':
    !t.tracking?'Live trade coverage is interrupted; waiting to resubscribe. ':
    d.qualified?'Current entry criteria remain active. ':'Entry criteria are no longer active. ')+
   'No orders are placed.'):
  d.qualified?
  'ENTRY WATCH ONLY: FDV is in the configured zone with short-term positive buying and enough observed unique buyers. No order is placed.':
  d.inZone?'In your preferred '+zone+' FDV area; verifying volume, distinct wallet participation and fast buying flow.':
  'Early-accumulation signals begin near '+usd(state.rules?.earlyMinUsd??6000)+
  ' FDV, while Momentum Breakout is monitored up to '+usd(state.rules?.breakoutMaxUsd??25000)+
  ') and Sell Absorption. All require observed buying pressure and wallet breadth. Creator selling alone does not reject a token.';
 const linkHash=JSON.stringify(t.links||{});
 if(linkHash!==o.linksHash){o.linksHash=linkHash;addLinks(o.links,t.links)}
 const evidence=t.social?.evidence||[],evidenceHash=JSON.stringify(evidence);
 if(evidenceHash!==o.evidenceHash){o.evidenceHash=evidenceHash;const links={};evidence.forEach((x,i)=>links[(x.source||'source')+' '+(i+1)]=x.url);addLinks(o.social,links)}
 o.socialText.textContent=t.social?.count?'Verified references: '+t.social.count:'No independent social collector is connected; creator links are not scored.';
}
// Full saved-ledger trade blotter. Never populated from the 160-token live UI slice.
const HISTORY_STRATEGIES=[
 ['all','ALL STRATEGIES'],['primary','PRIMARY PAPER'],['shadow','MOMENTUM SHADOW'],
 ['firstAlert','FIRST ALERT'],['runnerHold','RUNNER HOLD'],
 ['firstRunner','FIRST RUNNER'],['earlyCap','EARLY CAP SNIPER']
];
const history={strategy:'all',status:'ALL',search:'',page:1,limit:50,
 data:null,error:null,loading:false,requestId:0,lastUpdatedAt:0};
const historyExpanded=new Set();
const historyId=r=>r.strategy+':'+r.mint;
const historyTime=at=>Number.isFinite(at)?new Date(at).toLocaleString('en-US',{
 month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'
}):'—';
const historyCap=n=>Number.isFinite(n)?usd(n):'—';
const historyMoney=n=>Number.isFinite(n)?(n>=0?'+':'')+usd(n):'—';
function historyQuery(format=null){
 const q=new URLSearchParams({strategy:history.strategy,status:history.status,
  search:history.search,page:String(history.page),limit:String(history.limit)});
 if(format)q.set('format',format);
 return '/api/trades?'+q.toString();
}
function historyCell(tr,value,cls=''){
 const td=e('td',cls,value);tr.append(td);return td;
}
function historyDetail(r){
 const detail=e('div','history-detail');
 const title=e('div','history-detail-title','OBSERVED POSITION TIMELINE · '+r.strategyLabel);
 detail.append(title);
 const meta=e('div','history-meta');
 for(const [label,value] of [
  ['Mint',r.mint],['Setup',r.route||'—'],
  ['Signal FDV',historyCap(r.signalFdvUsd)],
  ['Entry sequence',r.entrySequence??'—'],
  ['Entry stake',historyCap(r.stakeUsd)],
  ['Current observed FDV',historyCap(r.lastObservedFdvUsd)],
  ['Last reason',r.reason||'—']
 ]){
  const span=e('span','history-meta-item');
  span.append(e('b',null,label),document.createTextNode(String(value)));
  meta.append(span);
 }
 detail.append(meta);
 const timeline=e('div','history-timeline');
 if(Number.isFinite(r.signalAt)){
  const event=e('div','history-leg');
  event.append(e('strong',null,'SIGNAL'),e('span',null,historyTime(r.signalAt)),
   e('span',null,'Observed '+historyCap(r.signalFdvUsd)));
  timeline.append(event);
 }
 if(Number.isFinite(r.openedAt)){
  const event=e('div','history-leg');
  event.append(e('strong',null,'ENTRY · PAPER PROXY'),e('span',null,historyTime(r.openedAt)),
   e('span',null,historyCap(r.entryFdvUsd)),
   e('span',null,'SEQ '+(r.entrySequence??'UNKNOWN')));
  timeline.append(event);
 }else{
  const event=e('div','history-leg');
  event.append(e('strong',null,'NO ENTRY OBSERVED'),e('span',null,r.status),
   e('span',null,r.reason||'No paper entry yet'));
  timeline.append(event);
 }
 for(const leg of r.exitDetails){
  const event=e('div','history-leg');
  event.append(e('strong',null,'EXIT '+leg.index+' · PAPER PROXY'),
   e('span',null,historyTime(leg.at)),e('span',null,historyCap(leg.observedFdvUsd)),
   e('span',null,leg.reason||'—'),
   e('span',null,(Number.isFinite(leg.fraction)?num(leg.fraction*100,0)+'% · ':'')+
    historyMoney(leg.proxyPnlUsd)),
   e('span',null,leg.executionStatus||'UNVERIFIED'));
  timeline.append(event);
 }
 if(r.pendingExit){
  const intent=e('div','history-leg history-leg-pending');
  intent.append(e('strong',null,'EXIT INTENT · NO FILL'),
   e('span',null,historyTime(r.pendingExit.triggerAt)),
   e('span',null,historyCap(r.pendingExit.triggerFdvUsd)),
   e('span',null,r.pendingExit.reason||'UNKNOWN'),
   e('span',null,'Awaiting later observed trade'));
  timeline.append(intent);
 }
 detail.append(timeline);
 const links=e('div','history-links');
 const pump=e('a',null,'View token on pump.fun ↗');
 pump.href='https://pump.fun/coin/'+encodeURIComponent(r.mint);
 pump.target='_blank';pump.rel='noopener noreferrer';links.append(pump);
 const replay=e('a',null,'Open observation replay ↗');
 replay.href='/api/replay?mint='+encodeURIComponent(r.mint);
 replay.target='_blank';replay.rel='noopener noreferrer';links.append(replay);
 detail.append(links);
 detail.append(e('p','history-caveat','Paper-only FDV marks, not executable quotes. Partial exit legs and queued exit intents remain distinct observations; model-only evidence does not establish real fillability.'));
 return detail;
}
function renderTradeHistory(){
 const d=history.data;
 $('historyTotal').textContent=num(d?.total??0,0);
 const tabs=$('historyStrategyTabs');
 tabs.replaceChildren(...HISTORY_STRATEGIES.map(([key,label])=>{
  const count=key==='all'?Object.values(d?.byStrategy??{}).reduce((n,b)=>n+b.total,0):
   d?.byStrategy?.[key]?.total??0;
  const btn=e('button','history-tab'+(history.strategy===key?' active':''),label+' · '+num(count,0));
  btn.type='button';btn.setAttribute('aria-pressed',String(history.strategy===key));
  btn.onclick=()=>{
   if(history.strategy===key)return;
   history.strategy=key;history.page=1;historyExpanded.clear();
   renderTradeHistory();void refreshTradeHistory();
  };
  return btn;
 }));
 $('historyExport').href=historyQuery('csv');
 const body=$('historyRows');
 if(history.error){
  const tr=e('tr');const td=historyCell(tr,history.error+' · Use Refresh history to retry','history-empty');
  td.colSpan=8;body.replaceChildren(tr);
 }else if(!d){
  const tr=e('tr');const td=historyCell(tr,'Loading complete saved trade ledgers…','history-empty');
  td.colSpan=8;body.replaceChildren(tr);
 }else if(!d.rows?.length){
  const tr=e('tr');const td=historyCell(tr,'No saved positions match this strategy and filter. New paper positions appear here automatically.','history-empty');
  td.colSpan=8;body.replaceChildren(tr);
 }else{
  const rows=[];
  for(const r of d.rows){
   const expanded=historyExpanded.has(historyId(r));
   const tr=e('tr','history-position-row');
   const first=e('td','history-identity');
   const btn=e('button','history-toggle');
   btn.type='button';
   btn.setAttribute('aria-expanded',String(expanded));
   btn.setAttribute('aria-label',(expanded?'Collapse':'Expand')+' '+r.strategyLabel+' '+r.mint);
   const token=e('span','history-token',
    r.name||r.symbol||r.mint.slice(0,6)+'…'+r.mint.slice(-5));
   const sub=e('span','history-mint',r.strategyLabel+' · '+r.mint.slice(0,8)+'…'+r.mint.slice(-6));
   btn.append(e('span','history-chevron',expanded?'▾':'▸'),token,sub);
   btn.onclick=()=>{
    const id=historyId(r);
    if(historyExpanded.has(id))historyExpanded.delete(id);else historyExpanded.add(id);
    renderTradeHistory();
   };
   first.append(btn);tr.append(first);
   historyCell(tr,r.status.replaceAll('_',' '),'history-state history-state-'+r.status.toLowerCase());
   historyCell(tr,historyTime(r.openedAt),'history-numeric');
   historyCell(tr,historyCap(r.entryFdvUsd),'history-numeric');
   historyCell(tr,historyCap(r.exitFdvUsd),'history-numeric');
   const pnl=r.status==='CLOSED'||r.realizedProxyPnlUsd!==0?
    historyMoney(r.realizedProxyPnlUsd):'—';
   historyCell(tr,pnl,'history-numeric '+(Number.isFinite(r.realizedProxyPnlUsd)&&
    (r.status==='CLOSED'||r.realizedProxyPnlUsd!==0)?
    (r.realizedProxyPnlUsd>=0?'positive':'negative'):''));
   historyCell(tr,num(r.exitCount,0)+(r.pendingExit?' + pending':''),
    'history-numeric');
   historyCell(tr,(r.executionStatus||'UNVERIFIED').replaceAll('_',' '),'history-quality');
   rows.push(tr);
   if(expanded){
    const detailRow=e('tr','history-detail-row');
    const cell=historyCell(detailRow,'');cell.colSpan=8;
    cell.append(historyDetail(r));
    rows.push(detailRow);
   }
  }
  body.replaceChildren(...rows);
 }
 const start=d&&d.total>0?(d.page-1)*d.limit+1:0;
 const end=d?Math.min(d.total,d.page*d.limit):0;
 $('historyRange').textContent=d?
  num(start,0)+'–'+num(end,0)+' of '+num(d.total,0)+' matched saved positions':
  'Loading saved paper positions…';
 $('historyPage').textContent='Page '+num(d?.page??1,0)+' of '+
  num(Math.max(1,d?.pages??1),0);
 $('historyPrev').disabled=!d||d.page<=1;
 $('historyNext').disabled=!d||d.page>=d.pages;
 $('historyRefresh').disabled=history.loading;
}
async function refreshTradeHistory(silent=false){
 const requestId=++history.requestId;
 if(!silent){history.loading=true;renderTradeHistory()}
 try{
  const response=await fetch(historyQuery(),{cache:'no-store'});
  if(!response.ok)throw Error('HTTP '+response.status);
  const data=await response.json();
  if(!Array.isArray(data.rows)||!data.byStrategy)throw Error('Invalid history response');
  if(requestId!==history.requestId)return;
  history.data=data;history.error=null;history.lastUpdatedAt=Date.now();
 }catch(error){
  if(requestId!==history.requestId)return;
  history.error='Trade history unavailable ('+String(error?.message||error)+')';
 }finally{
  if(requestId===history.requestId){
   history.loading=false;renderTradeHistory();
  }
 }
}
function selectHistoryStrategy(key){
 if(!HISTORY_STRATEGIES.some(([name])=>name===key))return;
 history.strategy=key;history.page=1;historyExpanded.clear();
 renderTradeHistory();void refreshTradeHistory();
 $('tradeHistory').scrollIntoView({behavior:reduceMotion?'instant':'smooth',block:'start'});
}
function renderStrategyLab(){
 const lab=state.strategyLab||null;
 const body=$('strategyLabRows');
 if(!body)return;
 if(!lab?.rows?.length){
  body.replaceChildren(e('tr',null));
  body.firstChild.append(e('td',null,'No strategy performance data'));
  body.firstChild.firstChild.colSpan=8;
  $('strategyLabNote').textContent='Waiting for saved strategy positions.';
  return;
 }
 const signed=v=>Number.isFinite(v)?(v>=0?'+':'')+usd(v):'—';
 const rows=lab.rows.map(result=>{
  const tr=e('tr','strategy-lab-row');
  const cells=[
   result.label,
   num(result.open??0,0)+' / '+num(result.pending??0,0),
   num(result.closed??0,0),
   Number.isFinite(result.winRatePct)?num(result.winRatePct,1)+'%':'—',
   signed(result.totalClosedProxyPnlUsd),
   num(result.modeledClosed??0,0)+'/'+num(result.closed??0,0)+
    ' · UNVERIFIED '+num(result.unverifiedClosed??0,0),
   Number.isFinite(result.medianHoldMs)?num(result.medianHoldMs/1000,2)+'s':'—',
   result.matchedPair?.closedPairs?
    signed(result.matchedPair.differenceUsd)+' / '+result.matchedPair.closedPairs+' pairs':'—'
  ];
  cells.forEach((value,i)=>{
   const cell=e(i===0?'th':'td',null,value);
   if(i===0){
    cell.scope='row';
    cell.replaceChildren();
    const view=e('button','history-score-link',result.label+' · ALL TRADES');
    view.type='button';view.title='Show all saved '+result.label+' positions';
    view.onclick=()=>selectHistoryStrategy(result.key);
    cell.append(view);
   }
   if(i===4&&Number.isFinite(result.totalClosedProxyPnlUsd))
    cell.classList.add(result.totalClosedProxyPnlUsd>=0?'positive':'negative');
   if(i===7&&result.matchedPair?.closedPairs){
    cell.title=result.matchedPair.caveat;
    cell.classList.add('strategy-lab-pair');
   }
   tr.append(cell);
  });
  tr.dataset.strategy=result.key;
  return tr;
 });
 body.replaceChildren(...rows);
 $('strategyLabConfidence').textContent='NO VERIFIED EXECUTIONS · PROXY ONLY';
 const closed=lab.rows.reduce((n,r)=>n+r.closed,0);
 const modeled=lab.rows.reduce((n,r)=>n+r.modeledClosed,0);
 $('strategyLabNote').textContent=
  'Closed trades '+num(closed,0)+' · hypothetical pool models '+num(modeled,0)+
  ' · open risk excluded from realized proxy P&L · matched pairs are CLOSED/CLOSED only.';
 $('strategyLabIntegrity').textContent=state.journal?.hasKnownGaps?
  'JOURNAL GAP · REPLAY INCOMPLETE':
  state.feed?.status==='STALE'||state.feed?.status==='QUOTA_LIMITED'?
   'TRADE COVERAGE INTERRUPTED':
   'REPLAY IS OBSERVED-DATA ONLY';
}
function render(){
 renderStrategyLab();
 const online=!!state.connected&&!offline;
 $('connection').classList.toggle('connected',online);
 $('connection').replaceChildren(e('span','dot'),document.createTextNode(online?'CONNECTED':'RECONNECTING'));
 const feed=state.feed||{};
 const feedStatus=offline?'DISCONNECTED':feed.status||'AWAITING_TRADES';
 const serious=feedStatus==='STALE'||feedStatus==='QUOTA_LIMITED';
 $('streamStatus').textContent=offline?'Local dashboard offline':
  feedStatus==='QUOTA_LIMITED'?'TRADE DATA QUOTA LIMITED':
  feedStatus==='STALE'?'TRADE FEED STALLED · LAUNCHES STILL ARRIVING':
  online?'PumpDev transport connected':'Reconnecting…';
 const lastTradeAge=Number.isFinite(feed.tradeAgeMs)?
  ' · LAST TRADE '+num(feed.tradeAgeMs/1000,0)+'s ago':' · NO TRADE OBSERVED YET';
 $('streamNote').textContent=state.mode==='DEMO'?'SYNTHETIC DATA':
  serious?(feed.reason+lastTradeAge):
  state.authed?'Authenticated trade monitoring'+lastTradeAge:
  'Launch only · waiting for trade authentication';
 $('streamType').textContent=state.mode==='DEMO'?'SYNTHETIC DEMO':state.authed?'AUTHENTICATED':'LAUNCH-ONLY';
 const statusLabel={
  HEALTHY:'TRADES FLOWING',STALE:'TRADES STALE',QUOTA_LIMITED:'QUOTA LIMITED',
  DISCONNECTED:'FEED DISCONNECTED',AWAITING_COVERAGE:'NO TRADE COVERAGE',
  AWAITING_TRADES:'AWAITING TRADES',QUIET:'FEED QUIET'
 };
 const healthEl=$('feedHealthStatus');
 healthEl.textContent=statusLabel[feedStatus]||feedStatus;
 healthEl.dataset.status=feedStatus;
 $('streamStatus').dataset.feedStatus=feedStatus;
 const journal=state.journal||{};
 const recLabel=journal.enabled?
  journal.dropped||journal.lastError?'REC DEGRADED':
  'REC '+num(journal.written??0,0)+' EVENTS'+
   (journal.buffered?' · BUFFERED '+num(journal.buffered,0):' · FLUSHED')+
   (journal.recoveredWrites?' · LOCK RECOVERIES '+num(journal.recoveredWrites,0):''):
  'REC OFF'+(state.mode==='DEMO'?' · DEMO':'');
 $('journalStatus').textContent=recLabel+
  (state.tradeQuality?.duplicatesSkipped?' · DUPLICATES '+state.tradeQuality.duplicatesSkipped:'');
 $('journalStatus').classList.toggle('negative',!!(journal.dropped||journal.lastError));
 updateNumber($('launches'),num(state.launches??0,0));
 updateNumber($('tracked'),num(state.subscriptions??0,0));
 const tokens=state.tokens||[];
 // A confirmed provider stream remains visible regardless of the token's screening stage.
 // Also show in-flight subscribe requests so the lane does not falsely appear empty.
 const active=tokens.filter(t=>t.tracking||t.subscriptionStatus==='requested');
 const entries=tokens.filter(t=>Number.isFinite(t.entryPinnedAt)&&!t.entryDismissed);
 const rejected=tokens.filter(t=>t.stage==='REJECTED');
 updateNumber($('entryCount'),num(entries.length,0));
 updateNumber($('rejectedCount'),num(tokens.filter(t=>t.stage==='REJECTED'||t.stage==='EXPIRED').length,0));
 updateNumber($('tradeMessages'),num(state.trades??0,0));
 $('remaining').textContent=num(state.quota?.localRemaining,0)+' / '+num(state.quota?.limit,0);
 const capacity=state.capacity||{};
 const currentSignals=(state.tokens||[]).map(t=>t.intelligence?.state);
 const runnerCount=currentSignals.filter(x=>x==='POTENTIAL_RUNNER').length;
 const riskCount=currentSignals.filter(x=>x==='EXIT_WARNING'||x==='MOMENTUM_WEAKENING').length;
 $('fastSignals').textContent='RUNNERS '+runnerCount+' · RISK '+riskCount;
 const paper=state.paper||{};
 $('paperStatus').textContent=paper.enabled?'PAPER OPEN '+num(paper.open??0,0)+
  ' · CLOSED '+num(paper.closed??0,0)+
  ' · PROXY '+(Number(paper.totalClosedRealizedProxyPnlUsd??0)>=0?'+':'')+
   usd(paper.totalClosedRealizedProxyPnlUsd??0)+
  ' · MODEL ONLY '+num(paper.executionQuality?.modeledClosed??0,0)+
   '/'+num(paper.closed??0,0):
   'PAPER DISABLED';
 const shadow=state.shadow||{};
 $('shadowStatus').textContent=shadow.enabled?'SHADOW PAIRED '+num(shadow.paired??0,0)+
  ' · Δ '+(Number(shadow.pnlDifferenceUsd??0)>=0?'+':'')+usd(shadow.pnlDifferenceUsd??0)+
  ' · OPEN '+num(shadow.incomplete??0,0):'SHADOW OFF';
 const earlyCap=state.earlyCap||{};
 $('earlyCapStatus').textContent=earlyCap.enabled?
  'EARLY CAP OPEN '+num(earlyCap.open??0,0)+
  ' · PENDING '+num(earlyCap.pending??0,0)+
  ' · CLOSED '+num(earlyCap.closed??0,0)+
  ' · PROXY '+(Number(earlyCap.totalClosedRealizedProxyPnlUsd??0)>=0?'+':'')+
   usd(earlyCap.totalClosedRealizedProxyPnlUsd??0)+
  ' · 6K HITS '+num(earlyCap.reached6k??0,0):
   'EARLY CAP OFF';
 const firstRunner=state.firstRunner||{};
 $('firstRunnerStatus').textContent=firstRunner.enabled?
  'FIRST RUNNER OPEN '+num(firstRunner.open??0,0)+
  ' · PENDING '+num(firstRunner.pending??0,0)+
  ' · CLOSED '+num(firstRunner.closed??0,0)+
  ' · PROXY '+(Number(firstRunner.totalClosedRealizedProxyPnlUsd??0)>=0?'+':'')+
   usd(firstRunner.totalClosedRealizedProxyPnlUsd??0)+
  ' · PAIRED '+num(firstRunner.pairedWithFirstAlert??0,0)+
  ' · Δ '+(Number(firstRunner.pairedDifferenceUsd??0)>=0?'+':'')+
   usd(firstRunner.pairedDifferenceUsd??0):'FIRST RUNNER OFF';
 const runnerHold=state.runnerHold||{};
 $('runnerHoldStatus').textContent=runnerHold.enabled?
  'RUNNER HOLD OPEN '+num(runnerHold.open??0,0)+
  ' · CLOSED '+num(runnerHold.closed??0,0)+
  ' · PROXY '+(Number(runnerHold.totalClosedRealizedProxyPnlUsd??0)>=0?'+':'')+
   usd(runnerHold.totalClosedRealizedProxyPnlUsd??0)+
  ' · PAIRED '+num(runnerHold.pairedWithFirstAlert??0,0)+
  ' · Δ '+(Number(runnerHold.pairedDifferenceUsd??0)>=0?'+':'')+
   usd(runnerHold.pairedDifferenceUsd??0):'RUNNER HOLD OFF';
 const firstAlert=state.firstAlert||{};
 $('firstAlertStatus').textContent=firstAlert.enabled?
  'FIRST ALERT OPEN '+num(firstAlert.open??0,0)+
  ' · CLOSED '+num(firstAlert.closed??0,0)+
  ' · PROXY P&L '+(Number(firstAlert.totalClosedRealizedProxyPnlUsd??0)>=0?'+':'')+
   usd(firstAlert.totalClosedRealizedProxyPnlUsd??0)+
  ' · MODEL ONLY '+num(firstAlert.executionQuality?.modeledClosed??0,0)+
   '/'+num(firstAlert.closed??0,0)+
  ' · PAIRED '+num(firstAlert.pairedWithPaper??0,0):
  'FIRST ALERT OFF';
 $('capacityStatus').textContent='SLOTS '+num(capacity.confirmed??state.subscriptions??0,0)+
  '/'+num(capacity.slots??0,0)+' · FRESH '+num(capacity.discoveryReserveActive??0,0)+
  ' · PROTECTED '+num(capacity.protectedSelected??0,0)+'/'+num(capacity.protectedTotal??0,0)+
  (capacity.protectedWaiting?' · '+capacity.protectedWaiting+' CRITICAL WAITING':'')+
  (capacity.pinnedWaiting?' · '+capacity.pinnedWaiting+' PINNED WAITING':'');
 $('watches').textContent=num(tokens.filter(t=>t.social?.classification==='SOCIAL_WATCH').length,0);
 $('priceLabel').textContent=state.price?.solUsd?'SOL/USD '+usd(state.price.solUsd)+' · indicative FDV':'USD quote unavailable · only SOL FDV';
 $('quotaNote').textContent=(state.quota?.source||'Local usage is an estimate')+
  (state.quota?.providerQuotaConfirmed?' · PROVIDER CONFIRMED LIMIT':
   state.quota?.localQuotaReached?' · LOCAL COUNTER REACHED (NOT PROVIDER CONFIRMED)':'')+
  (capacity.discoveryPaused?(feedStatus==='STALE'? ' · DISCOVERY CANARY PROBES ONLY':' · NEW DISCOVERY PAUSED'):'');
 const warnings=[state.notice,capacity.warning,
  serious&&!capacity.warning?feed.reason:null,
  state.journal?.lastError,
  state.journal?.dropped?state.journal.dropped+' observations NOT recorded: storage queue overflow':null
 ].filter(Boolean);
 $('notice').hidden=!warnings.length;$('notice').textContent=warnings.join(' · ');
 const match=t=>(t.name+' '+t.symbol+' '+t.mint).toLowerCase().includes(search);
 const launches=tokens.filter(match).slice(0,130);
 const live=active.filter(match).sort((a,b)=>
  Number.isFinite(b.entryPinnedAt)-Number.isFinite(a.entryPinnedAt)||b.launched-a.launched);
 const entry=entries.filter(match).sort((a,b)=>b.entryPinnedAt-a.entryPinnedAt);
 $('launchCount').textContent=num(launches.length,0);$('subscriptionCount').textContent=num(live.length,0);$('entriesCount').textContent=num(entry.length,0);
 $('launchTabCount').textContent=num(launches.length,0);
 $('subscriptionTabCount').textContent=num(live.length,0);
 $('entryTabCount').textContent=num(entry.length,0);
 $('laneGrid').dataset.activeLane=activeLane;
 $('subscriptionEmpty').textContent=!state.authed&&state.mode!=='DEMO'?
  'Trade authentication inactive — check PumpDev API key. Launches remain visible but subscriptions cannot start.':
  !state.connected?'Provider disconnected — subscriptions will appear after reconnection.':
  capacity.pendingRequests>0?'Subscription requests pending provider acknowledgement.':
  state.subscriptions>0?'Confirmed subscriptions are not in the current token snapshot; inspect server logs.':
  'No active trade subscriptions. New eligible launches will appear here when capacity is available.';
 drawLane('launch','launchList','launchEmpty',launches);
 drawLane('subscription','subscriptionList','subscriptionEmpty',live);
 drawLane('entry','entryList','entryEmpty',entry);
 if(!selected&&tokens.length)selected=tokens[0].mint;
 const t=tokens.find(x=>x.mint===selected);
 if(t)updateInspector(t);
 else if(inspector){inspector=null;$('detail').replaceChildren(e('div','detail-empty','Select a token to inspect'))}
 renderedAt=Date.now();
}
async function refresh(){
 if(loading){needRefresh=true;return}loading=true;
 try{const r=await fetch('/api/state',{cache:'no-store'});if(!r.ok)throw Error('Status '+r.status);
  const data=await r.json();if(!Array.isArray(data.tokens))throw Error('Invalid state');
  observeActivity(data);Object.assign(state,data);offline=false;render();
 }catch{offline=true;render()}
 finally{loading=false;if(needRefresh){needRefresh=false;setTimeout(refresh,220)}}
}
let debounce=null;
let historySearchDebounce=null;
$('historyStatus').addEventListener('change',event=>{
 history.status=event.target.value;history.page=1;
 historyExpanded.clear();void refreshTradeHistory();
});
$('historyPageSize').addEventListener('change',event=>{
 history.limit=Number(event.target.value);history.page=1;
 historyExpanded.clear();void refreshTradeHistory();
});
$('historySearch').addEventListener('input',event=>{
 history.search=event.target.value.trim();
 history.page=1;historyExpanded.clear();
 clearTimeout(historySearchDebounce);
 historySearchDebounce=setTimeout(()=>{void refreshTradeHistory()},320);
});
$('historyRefresh').addEventListener('click',()=>{void refreshTradeHistory()});
$('historyPrev').addEventListener('click',()=>{
 if(history.page<=1)return;history.page--;historyExpanded.clear();void refreshTradeHistory();
});
$('historyNext').addEventListener('click',()=>{
 if(history.page>=(history.data?.pages??0))return;
 history.page++;historyExpanded.clear();void refreshTradeHistory();
});
renderTradeHistory();
void refreshTradeHistory();
setInterval(()=>{
 if(document.visibilityState!=='hidden'&&!history.loading&&
  Date.now()-history.lastUpdatedAt>=8000)void refreshTradeHistory(true);
},8000);
function schedule(){if(debounce)return;debounce=setTimeout(()=>{debounce=null;void refresh()},330)}
$('search').addEventListener('input',event=>{search=event.target.value.toLowerCase().trim();render()});
document.querySelectorAll('[data-lane-tab]').forEach(button=>button.addEventListener('click',()=>{
 activeLane=button.dataset.laneTab;
 document.querySelectorAll('[data-lane-tab]').forEach(el=>{
  const current=el===button;el.classList.toggle('active',current);el.setAttribute('aria-pressed',String(current));
 });
 $('laneGrid').dataset.activeLane=activeLane;
 if(window.matchMedia('(max-width: 1100px)').matches){
  $('laneGrid').scrollIntoView({behavior:'smooth',block:'start'});
 }
 render();
}));
document.querySelectorAll('[data-window]').forEach(b=>b.addEventListener('click',()=>{windowName=b.dataset.window;
 document.querySelectorAll('[data-window]').forEach(n=>n.classList.toggle('active',n===b));render()}));
const stream=new EventSource('/api/events');stream.onmessage=schedule;stream.onerror=()=>{offline=true;render()};
setInterval(()=>{if(Date.now()-renderedAt>1000)void refresh();else render()},1100);
void refresh();
