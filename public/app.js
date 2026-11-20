'use strict';
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n};
const asText=v=>v===null||v===undefined||v===''?'—':String(v);
const fmtNumber=v=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?'—':new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(Number(v));
const fmtAge=v=>{const seconds=Math.max(0,Math.floor((Date.now()-Number(v))/1000));return seconds<60?seconds+'s':seconds<3600?Math.floor(seconds/60)+'m':Math.floor(seconds/3600)+'h'};
const validUrl=value=>{try{const u=new URL(value);return u.protocol==='https:'?u.href:null}catch{return null}};
const statusText={pending:'PENDING',queued:'QUEUED',loading:'LOADING',loaded:'LOADED',partial:'PARTIAL',unavailable:'FAILED',unsupported:'UNSUPPORTED',skipped:'SKIPPED',missing:'MISSING',demo:'DEMO'};
const statusClass=s=>s==='loaded'?'good':s==='unavailable'||s==='unsupported'||s==='skipped'?'bad':'wait';
const view={tokens:[],launches:0,subscriptions:0,quota:{}};
let selection=null,filter='all',search='',connectionError=false,detailRefs=null;
const rows=new Map();
function imageCandidates(source){
 const src=validUrl(source);if(!src)return[];
 const list=[src],u=new URL(src),idx=u.pathname.indexOf('/ipfs/');
 if(idx>=0){
  const path=u.pathname.slice(idx) + u.search;
  for(const host of ['https://pump.mypinata.cloud','https://gateway.pinata.cloud','https://ipfs.io']){
   const candidate=host+path;if(!list.includes(candidate))list.push(candidate);
  }
 }
 return list.slice(0,4);
}
function avatar(token,large=false){
 const wrap=el('div','token-avatar'+(large?' large':''));
 const fallback=el('span','',((token.symbol||token.name||'?')[0]||'?').toUpperCase());
 wrap.append(fallback);
 const urls=imageCandidates(token.image);
 if(urls.length){
  const img=document.createElement('img');img.alt=(token.name||'Token')+' image';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
  let i=0;
  img.addEventListener('error',()=>{i++;if(i<urls.length){img.src=urls[i]}else{img.remove();wrap.title='Image unavailable at source gateways'}});
  img.src=urls[i];wrap.append(img);
 }
 return wrap;
}
function appendLink(container,label,url){
 const safe=validUrl(url);if(!safe)return;
 const a=el('a','',label);a.href=safe;a.target='_blank';a.rel='noopener noreferrer';container.append(a);
}
function makeRow(token){
 const row=el('button','token-row');row.type='button';row.dataset.mint=token.mint;
 const main=el('div','cell token-cell'),av=avatar(token),copy=el('div','token-copy'),
   name=el('div','name'),ticker=el('div','ticker');
 copy.append(name,ticker);main.append(av,copy);
 const age=el('div','cell age'),cap=el('div','cell number'),activity=el('div','cell activity pair'),
  social=el('div','cell social'),meta=el('div','cell meta');
 row.append(main,age,cap,activity,social,meta);
 row.addEventListener('click',()=>{selection=token.mint;render()});
 return {row,fields:{main,av,name,ticker,age,cap,activity,social,meta},image:token.image||null};
}
function updateRow(ref,t){
 const f=ref.fields;
 f.name.textContent=asText(t.name);f.ticker.textContent='$'+asText(t.symbol)+' · '+(t.mint||'').slice(0,7)+'…';
 f.age.textContent=fmtAge(t.launched);f.cap.textContent=fmtNumber(t.cap);
 const m=t.market||{};
 f.activity.replaceChildren(el('b','',String(m.buys??0)),document.createTextNode(' / '),el('em','',String(m.sells??0)));
 const social=t.social||{};
 f.social.replaceChildren(el('span','tag '+(social.classification==='SOCIAL_WATCH'?'good':''),social.count?String(social.score)+'/100':'NOT VERIFIED'));
 f.meta.replaceChildren(el('span','tag '+statusClass(t.metadata),statusText[t.metadata]||'PENDING'));
 if(ref.image!==(t.image||null)){
  f.av=avatar(t);
  f.main.replaceChild(f.av,f.main.firstChild);
  ref.image=t.image||null;
 }
 ref.row.classList.toggle('selected',selection===t.mint);
 ref.row.setAttribute('aria-pressed',String(selection===t.mint));
 ref.row.setAttribute('aria-label',asText(t.name)+', '+asText(t.symbol)+', metadata '+asText(t.metadata));
}
function buildDetail(t){
 const root=el('div','detail-inner');
 const hero=el('div','hero'),imageHolder=el('div',''),copy=el('div','');
 imageHolder.append(avatar(t,true));
 copy.append(el('div','name',t.name||'Unnamed token'),el('div','ticker','$'+asText(t.symbol)+' · '+t.mint));
 hero.append(imageHolder,copy);root.append(hero);
 const descriptionTitle=el('div','section-title','TOKEN DESCRIPTION'),description=el('p','description');
 const statusTitle=el('div','section-title','MARKET & SOURCE STATUS');
 root.append(descriptionTitle,description,statusTitle);
 const values={};
 for(const[k,label]of Object.entries({social:'Social signal',score:'Social score',confidence:'Evidence confidence',
   buys:'15s buys',sells:'15s sells',buyers:'Independent buying wallets',cap:'Market cap (SOL)',metadata:'Metadata status'})){
  const row=el('div','kv');row.append(el('span','',label));const val=el('strong');values[k]=val;row.append(val);root.append(row);
 }
 const error=el('div','failure');root.append(error);
 root.append(el('div','section-title','CREATOR LINKS · UNVERIFIED'));
 const links=el('div','links');root.append(links);
 root.append(el('div','section-title','VERIFIED SOCIAL EVIDENCE'));
 const evidence=el('div','links');root.append(evidence);
 const evidenceInfo=el('p','description');root.append(evidenceInfo);
 root.append(el('div','section-title','SOURCE'));
 const pump=el('div','links');appendLink(pump,'View on Pump.fun','https://pump.fun/coin/'+encodeURIComponent(t.mint));root.append(pump);
 $('detail').replaceChildren(root);
 return {mint:t.mint,imageHolder,image:t.image||null,copy,description,error,links,evidence,evidenceInfo,values,lastLinks:null,lastEvidence:null};
}
function updateDetail(t){
 if(!detailRefs||detailRefs.mint!==t.mint)detailRefs=buildDetail(t);
 const d=detailRefs,s=t.social||{},m=t.market||{};
 if(d.image!==(t.image||null)){d.image=t.image||null;d.imageHolder.replaceChildren(avatar(t,true))}
 d.description.textContent=t.description||'No description provided for this token.';
 const v={social:asText(s.classification||'NO_VERIFIED_SOCIAL'),score:s.count?s.score+'/100':'Not verified',
  confidence:s.count?s.confidence+'%':'—',buys:m.buys??0,sells:m.sells??0,
  buyers:m.buyers??0,cap:fmtNumber(t.cap),metadata:statusText[t.metadata]||'PENDING'};
 for(const[k,n]of Object.entries(d.values))n.textContent=asText(v[k]);
 d.error.hidden=!t.metadataError;
 d.error.textContent=t.metadataError?'Metadata issue: '+t.metadataError:'';
 const linkSignature=JSON.stringify(t.links||{});
 if(d.lastLinks!==linkSignature){
  d.lastLinks=linkSignature;d.links.replaceChildren();
  for(const[k,url]of Object.entries(t.links||{}))appendLink(d.links,k.toUpperCase(),url);
  if(!d.links.children.length)d.links.append(el('span','muted','No creator links in metadata'));
 }
 const evidenceSignature=JSON.stringify(s.evidence||[]);
 if(d.lastEvidence!==evidenceSignature){
  d.lastEvidence=evidenceSignature;d.evidence.replaceChildren();
  for(const item of s.evidence||[])appendLink(d.evidence,(item.source||'Source').toUpperCase(),item.url);
  if(!d.evidence.children.length)d.evidence.append(el('span','muted','No independently verified social posts'));
 }
 d.evidenceInfo.textContent=s.count?s.count+' verified observation(s)':'Social score intentionally remains unavailable without verified sources.';
}
function render(){
 $('connection').classList.toggle('connected',!!view.connected&&!connectionError);
 $('connection').innerHTML='<span class="dot"></span>'+(connectionError?'OFFLINE':view.connected?'CONNECTED':'RECONNECTING');
 $('launches').textContent=fmtNumber(view.launches||0);
 $('tracked').textContent=fmtNumber(view.subscriptions||0);
 $('watches').textContent=fmtNumber(view.tokens.filter(t=>t.social?.classification==='SOCIAL_WATCH').length);
 $('budget').textContent=fmtNumber(view.quota?.remaining);
 const note=view.notice||(!view.authed&&view.mode!=='DEMO'?'Trade sampling requires a valid PumpDev key; launches and metadata remain available.':'');
 $('notice').hidden=!note;$('notice').textContent=note;
 const shown=view.tokens.filter(t=>{
  if(search&&!((t.name||'')+' '+(t.symbol||'')+' '+(t.mint||'')).toLowerCase().includes(search))return false;
  if(filter==='images'&&!t.image)return false;
  if(filter==='tracked'&&!t.tracking)return false;
  if(filter==='social'&&!(t.social?.count>0))return false;
  return true;
 });
 $('feedCount').textContent=String(shown.length);
 $('feedSummary').textContent=view.tokens.length+' recent launches · '+(view.trades||0)+' trade messages';
 $('empty').hidden=shown.length>0;
 const nodes=[];
 for(const token of shown){
  let ref=rows.get(token.mint);
  if(!ref){ref=makeRow(token);rows.set(token.mint,ref)}
  updateRow(ref,token);nodes.push(ref.row);
 }
 $('tokenList').replaceChildren(...nodes);
 const existing=new Set(view.tokens.map(t=>t.mint));
 for(const mint of rows.keys())if(!existing.has(mint))rows.delete(mint);
 if(!selection&&view.tokens.length)selection=view.tokens[0].mint;
 const selected=view.tokens.find(t=>t.mint===selection);
 if(selected)updateDetail(selected);
 else if(detailRefs){detailRefs=null;$('detail').replaceChildren(el('div','detail-placeholder','Select a token to investigate'))}
}
let refreshing=false,scheduled=false;
async function refresh(){
 if(refreshing)return;
 refreshing=true;
 try{
  const r=await fetch('/api/state',{cache:'no-store'});
  if(!r.ok)throw Error('HTTP '+r.status);
  const data=await r.json();
  if(!Array.isArray(data.tokens))throw Error('Bad state');
  Object.assign(view,data);
  connectionError=false;render();
 }catch{connectionError=true;render()}
 finally{refreshing=false}
}
function schedule(){
 if(scheduled)return;
 scheduled=true;
 setTimeout(()=>{scheduled=false;void refresh()},350);
}
$('search').addEventListener('input',e=>{search=e.target.value.trim().toLowerCase();render()});
$('filter').addEventListener('change',e=>{filter=e.target.value;render()});
const events=new EventSource('/api/events');events.onmessage=schedule;events.onerror=()=>{connectionError=true;render()};
setInterval(()=>{void refresh()},4000);
void refresh();
