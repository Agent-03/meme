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
const SETUP_LABELS={EARLY_ACCUMULATION:'EARLY',MOMENTUM_BREAKOUT:'BREAKOUT',SELL_ABSORPTION:'RECOVERY'};
const SETUP_NAMES={EARLY_ACCUMULATION:'Early Accumulation',MOMENTUM_BREAKOUT:'Momentum Breakout',SELL_ABSORPTION:'Sell Absorption / Recovery'};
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
  activityMessage(label+' · 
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
 const bar=e('div','flow-track'),fill=e('span');bar.append(fill);
 row.append(top,metrics,status,reason,risk,bar);
 row.onclick=()=>{selected=t.mint;inspector=null;render()};
 let root=row;
 if(lane==='entry'){
  const wrapper=e('div','entry-card-wrap'),dismiss=e('button','entry-dismiss','Dismiss ×');
  dismiss.type='button';dismiss.title='Dismiss from Entries and stop its live trade subscription';
  dismiss.setAttribute('aria-label','Dismiss '+(t.name||t.symbol||'token')+' from Entries');
  dismiss.onclick=event=>{event.stopPropagation();void dismissEntry(t.mint)};
  wrapper.append(row,dismiss);root=wrapper;
 }
 return {root,select:row,art,name,symbol,ageLabel,capValue,activityKey,activityValue,flowBuy,flowSell,totalBuy,totalSell,scoreValue,tag,setupBadge,signalBadge,other,reason,risk,fill,lastImage:t.image||null};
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
 grid.append(overview,metrics,risks);
 $('detail').replaceChildren(grid);
 return {mint:t.mint,imageBox,name,mintEl:mint,description,decisionPanel,warnings,links,social,socialText,fdv,chart,widgets,totals,lifetimeNote,facts,entryText,dismissButton,replayLink,liveSignalPanel,liveSignalStatus,liveSignalText,liveSignalMetrics,lastImage:t.image||null,linksHash:null,evidenceHash:null,chartHash:null};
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
function render(){
 const online=!!state.connected&&!offline;
 $('connection').classList.toggle('connected',online);
 $('connection').replaceChildren(e('span','dot'),document.createTextNode(online?'CONNECTED':'RECONNECTING'));
 $('streamStatus').textContent=offline?'Local dashboard offline':online?'PumpDev stream connected':'Reconnecting…';
 $('streamNote').textContent=state.mode==='DEMO'?'SYNTHETIC DATA':state.authed?'Authenticated trade monitoring':'Launch only · waiting for trade authentication';
 $('streamType').textContent=state.mode==='DEMO'?'SYNTHETIC DEMO':state.authed?'AUTHENTICATED':'LAUNCH-ONLY';
 const journal=state.journal||{};
 const recLabel=journal.enabled?
  journal.dropped||journal.lastError?'REC DEGRADED':
  'REC '+num(journal.written??0,0)+' EVENTS':
  'REC OFF'+(state.mode==='DEMO'?' · DEMO':'');
 $('journalStatus').textContent=recLabel;
 $('journalStatus').classList.toggle('negative',!!(journal.dropped||journal.lastError));
 updateNumber($('launches'),num(state.launches??0,0));
 updateNumber($('tracked'),num(state.subscriptions??0,0));
 const tokens=state.tokens||[];
 const active=tokens.filter(t=>t.tracking&&!['REJECTED','EXPIRED'].includes(t.stage));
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
 $('capacityStatus').textContent='SLOTS '+num(capacity.confirmed??state.subscriptions??0,0)+
  '/'+num(capacity.slots??0,0)+' · FRESH '+num(capacity.discoveryReserveActive??0,0)+
  (capacity.pinnedWaiting?' · '+capacity.pinnedWaiting+' PINNED WAITING':'');
 $('watches').textContent=num(tokens.filter(t=>t.social?.classification==='SOCIAL_WATCH').length,0);
 $('priceLabel').textContent=state.price?.solUsd?'SOL/USD '+usd(state.price.solUsd)+' · indicative FDV':'USD quote unavailable · only SOL FDV';
 $('quotaNote').textContent=state.quota?.source||'Local usage is an estimate; provider usage is authoritative';
 const warnings=[state.notice,capacity.warning,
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
+(t.symbol||t.mint.slice(0,7))+' · '+
   (t.intelligence.reason||'new observed market signal'));
  activityHoldUntil=Date.now()+2300;
 }else if(Date.now()<activityHoldUntil){
  // Keep actionable-looking research alerts legible instead of immediately
  // replacing them with repetitive incoming trade-message counts.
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
 const bar=e('div','flow-track'),fill=e('span');bar.append(fill);
 row.append(top,metrics,status,reason,risk,bar);
 row.onclick=()=>{selected=t.mint;inspector=null;render()};
 let root=row;
 if(lane==='entry'){
  const wrapper=e('div','entry-card-wrap'),dismiss=e('button','entry-dismiss','Dismiss ×');
  dismiss.type='button';dismiss.title='Dismiss from Entries and stop its live trade subscription';
  dismiss.setAttribute('aria-label','Dismiss '+(t.name||t.symbol||'token')+' from Entries');
  dismiss.onclick=event=>{event.stopPropagation();void dismissEntry(t.mint)};
  wrapper.append(row,dismiss);root=wrapper;
 }
 return {root,select:row,art,name,symbol,ageLabel,capValue,activityKey,activityValue,flowBuy,flowSell,totalBuy,totalSell,scoreValue,tag,setupBadge,signalBadge,other,reason,risk,fill,lastImage:t.image||null};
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
 grid.append(overview,metrics,risks);
 $('detail').replaceChildren(grid);
 return {mint:t.mint,imageBox,name,mintEl:mint,description,decisionPanel,warnings,links,social,socialText,fdv,chart,widgets,totals,lifetimeNote,facts,entryText,dismissButton,replayLink,liveSignalPanel,liveSignalStatus,liveSignalText,liveSignalMetrics,lastImage:t.image||null,linksHash:null,evidenceHash:null,chartHash:null};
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
function render(){
 const online=!!state.connected&&!offline;
 $('connection').classList.toggle('connected',online);
 $('connection').replaceChildren(e('span','dot'),document.createTextNode(online?'CONNECTED':'RECONNECTING'));
 $('streamStatus').textContent=offline?'Local dashboard offline':online?'PumpDev stream connected':'Reconnecting…';
 $('streamNote').textContent=state.mode==='DEMO'?'SYNTHETIC DATA':state.authed?'Authenticated trade monitoring':'Launch only · waiting for trade authentication';
 $('streamType').textContent=state.mode==='DEMO'?'SYNTHETIC DEMO':state.authed?'AUTHENTICATED':'LAUNCH-ONLY';
 const journal=state.journal||{};
 const recLabel=journal.enabled?
  journal.dropped||journal.lastError?'REC DEGRADED':
  'REC '+num(journal.written??0,0)+' EVENTS':
  'REC OFF'+(state.mode==='DEMO'?' · DEMO':'');
 $('journalStatus').textContent=recLabel;
 $('journalStatus').classList.toggle('negative',!!(journal.dropped||journal.lastError));
 updateNumber($('launches'),num(state.launches??0,0));
 updateNumber($('tracked'),num(state.subscriptions??0,0));
 const tokens=state.tokens||[];
 const active=tokens.filter(t=>t.tracking&&!['REJECTED','EXPIRED'].includes(t.stage));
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
 $('capacityStatus').textContent='SLOTS '+num(capacity.confirmed??state.subscriptions??0,0)+
  '/'+num(capacity.slots??0,0)+' · FRESH '+num(capacity.discoveryReserveActive??0,0)+
  (capacity.pinnedWaiting?' · '+capacity.pinnedWaiting+' PINNED WAITING':'');
 $('watches').textContent=num(tokens.filter(t=>t.social?.classification==='SOCIAL_WATCH').length,0);
 $('priceLabel').textContent=state.price?.solUsd?'SOL/USD '+usd(state.price.solUsd)+' · indicative FDV':'USD quote unavailable · only SOL FDV';
 $('quotaNote').textContent=state.quota?.source||'Local usage is an estimate; provider usage is authoritative';
 const warnings=[state.notice,capacity.warning,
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
