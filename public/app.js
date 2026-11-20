'use strict';
const $=id=>document.getElementById(id);
const e=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n};
const svgNS='http://www.w3.org/2000/svg';
const svg=(tag,attrs={})=>{const n=document.createElementNS(svgNS,tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,String(v));return n};
const nf=new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
const integer=v=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':Math.floor(Number(v)).toLocaleString('en-US');
const num=(v,digits=2)=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('en-US',{maximumFractionDigits:digits});
const money=v=>{
 if(v===null||v===undefined||!Number.isFinite(Number(v)))return '—';
 const n=Number(v),a=Math.abs(n);
 return '$'+(a>=1e9?(n/1e9).toFixed(2)+'B':a>=1e6?(n/1e6).toFixed(2)+'M':a>=1e3?(n/1e3).toFixed(1)+'K':n.toFixed(2));
};
const pct=(v,d=1)=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':(v*100).toFixed(d)+'%';
const change=v=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':(v>=0?'+':'')+Number(v).toFixed(2)+'%';
const age=v=>{const x=Math.max(0,Math.floor((Date.now()-Number(v))/1000));return x<60?x+'s':x<3600?Math.floor(x/60)+'m':Math.floor(x/3600)+'h'};
const safeUrl=s=>{try{const u=new URL(s);return u.protocol==='https:'?u.href:null}catch{return null}};
const statuses={pending:'PENDING',queued:'QUEUED',loading:'LOADING',loaded:'LOADED',partial:'PARTIAL',unavailable:'FAILED',unsupported:'UNSUPPORTED',skipped:'SKIPPED',missing:'MISSING',demo:'DEMO'};
const statusClass=s=>s==='loaded'?'good':['unavailable','unsupported','skipped'].includes(s)?'bad':'warn';
const view={tokens:[],quota:{},price:{}};
let windowName='5s',filter='all',query='',selected=null,busy=false,pending=false,serverOffline=false,lastRenderedAt=0;
const rows=new Map();
function imageUrls(source){
 const url=safeUrl(source);if(!url)return[];
 const arr=[url],u=new URL(url),i=u.pathname.indexOf('/ipfs/');
 if(i>=0){const path=u.pathname.slice(i)+u.search;for(const host of ['https://pump.mypinata.cloud','https://gateway.pinata.cloud','https://ipfs.io']){const x=host+path;if(!arr.includes(x))arr.push(x)}}
 return arr.slice(0,4);
}
function avatar(t,big=false){
 const wrap=e('div','avatar'+(big?' big':'')),letter=e('span','',((t.symbol||t.name||'?')[0]||'?').toUpperCase());wrap.append(letter);
 const urls=imageUrls(t.image);
 if(urls.length){const img=e('img');img.alt=(t.name||'Token')+' artwork';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';let i=0;
 img.onerror=()=>{i++;if(i<urls.length)img.src=urls[i];else img.remove()};img.src=urls[0];wrap.append(img)}
 return wrap;
}
function link(parent,label,url){
 const href=safeUrl(url);if(!href)return;
 const a=e('a','',label);a.href=href;a.target='_blank';a.rel='noopener noreferrer';parent.append(a);
}
function metric(t){return t.market?.windows?.[windowName]||null}
function getCapLabel(t){return t.capUsd!==null&&t.capUsd!==undefined?money(t.capUsd):t.capSol!==null&&t.capSol!==undefined?num(t.capSol,2)+' SOL':'—'}
function createRow(t){
 const b=e('button','token-row');b.type='button';b.dataset.mint=t.mint;
 const asset=e('div','cell asset'),icon=avatar(t),info=e('div','asset-text'),name=e('div','asset-name'),symbol=e('div','asset-symbol');
 info.append(name,symbol);asset.append(icon,info);
 const aged=e('div','cell age'),fdv=e('div','cell fdv'),flow=e('div','cell flow'),share=e('div','cell share'),meta=e('div','cell');
 b.append(asset,aged,fdv,flow,share,meta);
 b.onclick=()=>{selected=t.mint;detail=null;render()};
 return {root:b,asset,icon,name,symbol,aged,fdv,flow,share,meta,lastImage:t.image||null};
}
function updateRow(r,t){
 r.name.textContent=t.name||'Unnamed';r.symbol.textContent='$'+(t.symbol||'—')+' · '+t.mint.slice(0,7)+'…';
 r.aged.textContent=age(t.launched);
 r.fdv.replaceChildren(e('strong','',getCapLabel(t)),e('span','',t.capSol===null||t.capSol===undefined?'Not resolved':num(t.capSol,3)+' SOL · FDV'));
 const m=metric(t)||{};
 const buys=e('strong','',String(m.buys??0)),sells=e('em','',String(m.sells??0)),volume=e('small','',m.totalSol===null||m.totalSol===undefined?'Volume —':num(m.totalSol,3)+' SOL');
 r.flow.replaceChildren(buys,document.createTextNode(' / '),sells,volume);
 const p=m.buyShare;
 const bar=e('span','mini-track'),fill=e('span');fill.style.width=(p===null||p===undefined?0:Math.max(0,Math.min(100,p*100)))+'%';bar.append(fill);
 r.share.replaceChildren(document.createTextNode(pct(p,0)),bar);
 const status=e('span','tag '+statusClass(t.metadata),statuses[t.metadata]||'PENDING');
 r.meta.replaceChildren(status);
 if(r.lastImage!==(t.image||null)){const fresh=avatar(t);r.asset.replaceChild(fresh,r.icon);r.icon=fresh;r.lastImage=t.image||null}
 r.root.classList.toggle('active',t.mint===selected);
 r.root.setAttribute('aria-pressed',String(t.mint===selected));
 r.root.title=t.name+' · '+(t.tracking?'Streaming trades':'Not currently streaming trades');
}
function chart(container,points){
 container.replaceChildren();
 const series=(points||[]).filter(x=>Number.isFinite(x.capSol));
 if(series.length<2){container.append(e('div','chart-empty','Waiting for valuation ticks'));return}
 const w=340,h=115,pad=9,min=Math.min(...series.map(x=>x.capSol)),max=Math.max(...series.map(x=>x.capSol)),range=Math.max(.0001,max-min),first=series[0].at,last=series[series.length-1].at,timeRange=Math.max(1000,last-first);
 const coords=series.map(x=>[pad+(x.at-first)/timeRange*(w-pad*2),pad+(max-x.capSol)/range*(h-pad*2)]);
 const d=coords.map((p,i)=>(i?'L':'M')+p[0].toFixed(2)+','+p[1].toFixed(2)).join(' ');
 const rising=series[series.length-1].capSol>=series[0].capSol;
 const graph=svg('svg',{viewBox:'0 0 '+w+' '+h,role:'img','aria-label':'Observed fully diluted market cap from recent streamed trades'});
 const defs=svg('defs'),grad=svg('linearGradient',{id:'chartFill',x1:0,y1:0,x2:0,y2:1}),base=rising?'#7edcbe':'#f19aa9';
 grad.append(svg('stop',{offset:'0%','stop-color':base,'stop-opacity':'.22'}),svg('stop',{offset:'100%','stop-color':base,'stop-opacity':0}));
 defs.append(grad);graph.append(defs);
 for(let i=1;i<=3;i++)graph.append(svg('line',{x1:pad,y1:h*i/4,x2:w-pad,y2:h*i/4,stroke:'#424158','stroke-width':'.7','stroke-dasharray':'3 6'}));
 graph.append(svg('path',{d:d+' L'+coords[coords.length-1][0]+','+(h-pad)+' L'+pad+','+(h-pad)+' Z',fill:'url(#chartFill)'}));
 graph.append(svg('path',{d,fill:'none',stroke:base,'stroke-width':2.4,'stroke-linejoin':'round','stroke-linecap':'round'}));
 const tip=coords[coords.length-1];graph.append(svg('circle',{cx:tip[0],cy:tip[1],r:3.5,fill:base}));
 container.append(graph);
}
let detail=null;
function createDetail(t){
 const root=e('div','detail-body');
 const header=e('div','detail-header'),img=e('div'),who=e('div'),name=e('div','detail-name'),mint=e('div','detail-mint');
 img.append(avatar(t,true));who.append(name,mint);header.append(img,who);root.append(header);
 const desc=e('div','detail-description');root.append(desc);
 root.append(e('div','segment-title','FULLY DILUTED VALUATION'));
 const fdv=e('div','detail-fdv'),price=e('strong'),sol=e('small');fdv.append(price,sol);root.append(fdv);
 const plot=e('div','chart-card'),graph=e('div'),legend=e('div','chart-caption');legend.append(e('span','','OBSERVED TICKS · UP TO 5 MIN'),e('span','','SOL FDV'));plot.append(graph,legend);root.append(plot);
 root.append(e('div','segment-title','HIGH-FREQUENCY FLOW · SELECTED WINDOW'));
 const metrics=e('div','mini-metrics'),widgets={};
 for(const [key,label] of [['buys','BUY TRADES'],['sells','SELL TRADES'],['rate','MESSAGES / SEC'],['vol','NET SOL FLOW']]){
  const item=e('div','mini-metric'),l=e('label','',label),v=e('strong');item.append(l,v);metrics.append(item);widgets[key]=v;
 }
 root.append(metrics);
 const entries={};
 root.append(e('div','segment-title','STREAM QUALITY'));
 for(const [key,label] of [['buyers','Distinct buyers'],['share','Buy trade share'],['change','FDV change (window)'],['coverage','Trade coverage'],['last','Last observed trade'],['meta','Metadata'],['social','Social evidence']]){
  const item=e('div','kv'),name=e('span','',label),val=e('strong');item.append(name,val);root.append(item);entries[key]=val;
 }
 const err=e('div','err');root.append(err);
 root.append(e('div','segment-title','PROJECT LINKS · NOT VERIFIED'));
 const links=e('div','detail-links');root.append(links);
 root.append(e('div','segment-title','INDEPENDENT SOCIAL REFERENCES'));
 const evidence=e('div','detail-links');root.append(evidence);
 const evidenceCaption=e('p','caption');root.append(evidenceCaption);
 root.append(e('div','segment-title','ON-CHAIN SOURCE'));
 const source=e('div','detail-links');link(source,'OPEN IN PUMP.FUN ↗','https://pump.fun/coin/'+encodeURIComponent(t.mint));root.append(source);
 $('detail').replaceChildren(root);
 return {mint:t.mint,root,img,name,mintEl:mint,desc,fdv:price,sol,graph,widgets,entries,err,links,evidence,evidenceCaption,lastImage:t.image||null,lastLinks:null,lastEvidence:null,lastChart:null};
}
function updateDetail(t){
 if(!detail||detail.mint!==t.mint)detail=createDetail(t);
 const d=detail,m=metric(t)||{},soc=t.social||{};
 d.name.textContent=t.name||'Unnamed';d.mintEl.textContent='$'+(t.symbol||'—')+' · '+t.mint;
 if(d.lastImage!==(t.image||null)){d.img.replaceChildren(avatar(t,true));d.lastImage=t.image||null}
 d.desc.textContent=t.description||'No token description available yet.';
 d.fdv.textContent=getCapLabel(t);
 d.sol.textContent=t.capSol===null||t.capSol===undefined?'Quote context unresolved':num(t.capSol,4)+' SOL · '+(view.price?.solUsd?'USD estimated':'USD quote unavailable');
 const points=t.market?.chart||[],signature=points.length?(points.length+':'+points[points.length-1].at+':'+points[points.length-1].capSol):'none';
 if(signature!==d.lastChart){d.lastChart=signature;chart(d.graph,points)}
 d.widgets.buys.textContent=integer(m.buys??0);d.widgets.sells.textContent=integer(m.sells??0);
 d.widgets.rate.textContent=num(m.tps,1);d.widgets.vol.textContent=m.buySol===null||m.sellSol===null?'—':(m.buySol-m.sellSol>=0?'+':'')+num(m.buySol-m.sellSol,3);
 d.widgets.vol.className=m.buySol!==null&&m.sellSol!==null?(m.buySol-m.sellSol>=0?'positive':'negative'):'neutral';
 d.entries.buyers.textContent=integer(m.buyers??0);d.entries.share.textContent=pct(m.buyShare);
 d.entries.change.textContent=change(m.capChangePct);
 d.entries.change.className=m.capChangePct>0?'positive':m.capChangePct<0?'negative':'';
 d.entries.coverage.textContent=t.tracking?'LIVE · CURRENTLY SUBSCRIBED':'PARTIAL · NOT CURRENTLY SUBSCRIBED';
 d.entries.last.textContent=t.market?.lastTradeAt?age(t.market.lastTradeAt)+' ago':'No trades observed';
 d.entries.meta.textContent=statuses[t.metadata]||'UNKNOWN';
 d.entries.social.textContent=soc.count?String(soc.score)+'/100 ('+soc.count+' events)':'NO VERIFIED EVIDENCE';
 d.err.hidden=!t.metadataError;d.err.textContent=t.metadataError?'Metadata: '+t.metadataError:'';
 const l=JSON.stringify(t.links||{});
 if(l!==d.lastLinks){d.lastLinks=l;d.links.replaceChildren();for(const [name,url] of Object.entries(t.links||{}))link(d.links,name.toUpperCase()+' ↗',url);
  if(!d.links.childNodes.length)d.links.append(e('span','small-muted','No creator links supplied'))}
 const ev=JSON.stringify(soc.evidence||[]);
 if(ev!==d.lastEvidence){d.lastEvidence=ev;d.evidence.replaceChildren();for(const ref of soc.evidence||[])link(d.evidence,(ref.source||'source').toUpperCase()+' ↗',ref.url);
  if(!d.evidence.childNodes.length)d.evidence.append(e('span','small-muted','No independently verified references'))}
 d.evidenceCaption.textContent='A creator-provided X, website or Telegram link is not proof of social attention. Scores are research heuristics, not trade recommendations.';
}
function render(){
 const ok=view.connected&&!serverOffline;
 $('connection').classList.toggle('connected',ok);
 $('connection').replaceChildren(e('span','status-dot'),document.createTextNode(ok?'CONNECTED':'RECONNECTING'));
 $('streamStatus').textContent=serverOffline?'Local server unavailable':ok?'PumpDev stream connected':'Reconnecting to data source';
 $('streamNote').textContent=view.mode==='DEMO'?'Synthetic demo mode':view.authed?'Authenticated trade feed':'Launch-only or awaiting authentication';
 $('launches').textContent=integer(view.launches??0);
 $('tracked').textContent=integer(view.subscriptions??0);
 $('watches').textContent=integer((view.tokens||[]).filter(t=>t.social?.classification==='SOCIAL_WATCH').length);
 const q=view.quota||{},limit=q.limit??50000,local=q.localUsed??0;
 $('remaining').textContent=integer(q.localRemaining??limit);
 $('quotaUsage').textContent=integer(local)+' / '+integer(limit)+' observed locally · '+integer(q.reserve??0)+' reserve';
 $('quotaReset').textContent=q.resetAt?'Reset: '+new Date(q.resetAt).toLocaleDateString('en-US',{month:'short',day:'numeric'}):'Reset date unknown';
 $('quotaUsedBar').style.width= Math.min(100,Math.max(0,local/Math.max(1,limit)*100))+'%';
 $('priceLabel').textContent=view.price?.solUsd?'SOL/USD '+money(view.price.solUsd)+' · '+(view.price.source||'spot')+' · indicative valuation':'SOL/USD unavailable · displaying SOL fully diluted valuation';
 const note=view.notice||'';
 $('notice').hidden=!note;$('notice').textContent=note;
 const list=view.tokens||[];
 $('feedSummary').textContent=integer(list.length)+' recent launches · '+integer(view.trades??0)+' observed trade messages · '+windowName+' flow';
 $('flowLabel').textContent=windowName.toUpperCase();
 const shown=list.filter(t=>{
  if(query&&!((t.name||'')+' '+(t.symbol||'')+' '+t.mint).toLowerCase().includes(query))return false;
  if(filter==='images'&&!t.image)return false;
  if(filter==='tracked'&&!t.tracking)return false;
  if(filter==='social'&&!(t.social?.count>0))return false;
  return true;
 });
 $('feedCount').textContent=integer(shown.length);
 $('empty').hidden=shown.length>0;
 if(!selected&&list.length)selected=list[0].mint;
 // Update existing elements in place to retain loaded images and browser scroll position.
 const fragment=document.createDocumentFragment();
 for(const t of shown){
  let r=rows.get(t.mint);if(!r){r=createRow(t);rows.set(t.mint,r)}updateRow(r,t);fragment.append(r.root);
 }
 $('tokenList').replaceChildren(fragment);
 const visible=new Set(list.map(t=>t.mint));for(const mint of rows.keys())if(!visible.has(mint))rows.delete(mint);
 const t=list.find(x=>x.mint===selected);
 if(t)updateDetail(t);
 if(!t&&detail){detail=null;$('detail').replaceChildren(e('div','detail-empty','Select a token to investigate'))}
 lastRenderedAt=Date.now();
}
async function refresh(){
 if(busy){pending=true;return}
 busy=true;
 try{
  const response=await fetch('/api/state',{cache:'no-store'});
  if(!response.ok)throw Error('Bad HTTP response');
  const data=await response.json();
  if(!Array.isArray(data.tokens))throw Error('Invalid stream response');
  Object.assign(view,data);serverOffline=false;render();
 }catch{serverOffline=true;render()}
 finally{busy=false;if(pending){pending=false;setTimeout(refresh,180)}}
}
let timer=null;
function schedule(){if(timer)return;timer=setTimeout(()=>{timer=null;void refresh()},300)}
$('search').addEventListener('input',evt=>{query=evt.target.value.trim().toLowerCase();render()});
document.querySelectorAll('[data-window]').forEach(b=>b.addEventListener('click',()=>{
 windowName=b.dataset.window;
 document.querySelectorAll('[data-window]').forEach(x=>x.classList.toggle('active',x===b));render();
}));
document.querySelectorAll('[data-filter]').forEach(b=>b.addEventListener('click',()=>{
 filter=b.dataset.filter;document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('active',x===b));render();
}));
const stream=new EventSource('/api/events');stream.onmessage=schedule;stream.onerror=()=>{serverOffline=true;render()};
setInterval(()=>{if(Date.now()-lastRenderedAt>900)void refresh();else render()},1000);
void refresh();
