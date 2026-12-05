// Live projection UI; all transitions come from consecutive valid snapshots.
const $=id=>document.getElementById(id);
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const fmt=x=>finite(x)?x.toLocaleString('en-US',{maximumFractionDigits:2}):'—';
const usd=x=>finite(x)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2}).format(x):'—';
const short=x=>typeof x==='string'?x.slice(0,6)+'…'+x.slice(-4):'—';
const label=t=>t.symbol||t.name||short(t.mint);
const window5=t=>t.windows?.['5m']??{};
const hosts=new Set(['pump.mypinata.cloud','ipfs.io','gateway.pinata.cloud','dweb.link','ipfs.filebase.io','arweave.net','j7m.io','meta.uxento.io','cdn.tokencdn.xyz','gateway.irys.xyz','turbo-gateway.com']);
export function safeImage(value){
 if(typeof value!=='string'||value.length>1024)return null;
 try{const u=new URL(value);return u.protocol==='https:'&&hosts.has(u.hostname)&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash?u.href:null}catch{return null}
}
export function volume(t){
 const w=window5(t);if(finite(w.volumeUsd)&&w.volumeUsd>=0)return {value:w.volumeUsd,partial:false};
 if(finite(w.observedPricedVolumeUsd)&&w.observedPricedVolumeUsd>=0&&finite(w.buys)&&finite(w.sells)&&finite(w.unpricedTrades)&&w.buys+w.sells>w.unpricedTrades)return {value:w.observedPricedVolumeUsd,partial:true};
 return {value:null,partial:false}
}
export function snapshot(result,now=Date.now()){
 const d=result?.data,s=d?.status,ts=s?.snapshotAtMs;
 if(!result?.ok||s?.healthy!==true||!finite(ts)||ts>now+5000||now-ts>20000||!Array.isArray(d.tokens)||d.tokens.length>500||d.total!==d.tokens.length||s.visibleTokens!==d.tokens.length)return null;
 const map=new Map();for(const t of d.tokens){if(typeof t.mint!=='string'||typeof t.active!=='boolean'||map.has(t.mint))return null;map.set(t.mint,t)}
 if([...map.values()].filter(t=>t.active).length!==s.qualifiedTokens)return null;
 return {at:ts,map,indexed:s.indexedTokens,cursor:s.cursor}
}
export function changes(before,after){
 const out=[];for(const [k,t] of after){const old=before.get(k);if(!old)out.push({mint:k,kind:'ENTER_VIEW',token:t});else if(old.active!==t.active)out.push({mint:k,kind:t.active?'QUALIFIED':'RETURNED_TO_OBSERVATION',token:t})}
 for(const [k,t] of before)if(!after.has(k))out.push({mint:k,kind:'LEFT_VIEW',token:t});
 return out
}
const kinds={ENTER_VIEW:'Entered recent view',QUALIFIED:'Qualified',RETURNED_TO_OBSERVATION:'Returned to observation',LEFT_VIEW:'Left recent view'};
function node(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
function makeRow(t,onSelect){
 const row=node('button','token-row');row.type='button';row.dataset.mint=t.mint;
 const ident=node('span','token-identity'),avatar=node('span','token-avatar'),fallback=node('span','',label(t).slice(0,2).toUpperCase()),img=node('img');
 img.alt='';img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';img.dataset.ready='false';
 img.addEventListener('load',()=>{img.dataset.ready='true'});img.addEventListener('error',()=>{img.dataset.ready='false'});
 avatar.append(fallback,img);const labels=node('span','token-label'),name=node('strong'),sub=node('small');labels.append(name,sub);ident.append(avatar,labels);
 const v=node('span','token-number'),vn=node('span'),vs=node('small'),tr=node('span','token-number'),change=node('span','token-number');v.append(vn,vs);row.append(ident,v,tr,change);
 row.addEventListener('click',()=>onSelect(row._token));row._parts={fallback,img,name,sub,vn,vs,tr,change};return row
}
function patch(row,t,selected){
 row._token=t;const p=row._parts;const img=safeImage(t.imageUrl);if(row._image!==img){row._image=img;p.img.dataset.ready='false';if(img)p.img.src=img;else p.img.removeAttribute('src')}
 p.fallback.textContent=label(t).slice(0,2).toUpperCase();p.name.textContent=label(t);
 p.sub.textContent=(t.name&&t.name!==label(t)?t.name+' · ':'')+(t.quoteSymbol||t.protocolState||'Quote unknown');
 const vol=volume(t);p.vn.textContent=usd(vol.value);p.vs.textContent=vol.partial?'PARTIAL':vol.value===null?'UNKNOWN':'5m USD';
 const w=window5(t);p.tr.textContent=finite(w.buys)&&finite(w.sells)?fmt(w.buys+w.sells):'—';p.tr.title=finite(w.buys)&&finite(w.sells)?fmt(w.buys)+' buys / '+fmt(w.sells)+' sells':'Unknown trade count';
 const delta=t.priceStale===true?null:t.change5mPct;p.change.textContent=t.priceStale===true?'STALE':finite(delta)?(delta>0?'+':'')+fmt(delta)+'%':'—';p.change.className='token-number '+(finite(delta)?delta>0?'good':delta<0?'bad':'':t.priceStale?'warn':'');
 row.title=t.mint+' · '+(t.active===true?'QUALIFIED':t.active===false?(t.rejectionReasons??[]).join(', ')||'Not qualified':'Qualification unknown');
 row.setAttribute('aria-pressed',String(t.mint===selected))
}
function visible(r,container){if(!r||!container||r.width<1||r.height<1)return false;const b=container.getBoundingClientRect();return r.top>=b.top-2&&r.bottom<=b.bottom+2&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth}
function ghost(row,from,to){
 if(!row.animate||!from)return;const n=row.cloneNode(true);n.classList.add('token-flight');n.setAttribute('aria-hidden','true');n.tabIndex=-1;n.disabled=true;Object.assign(n.style,{left:from.left+'px',top:from.top+'px',width:from.width+'px',height:from.height+'px'});document.body.append(n);
 const frames=to?[{transform:'translate(0,0)',opacity:.95},{transform:'translate('+(to.left-from.left)+'px,'+(to.top-from.top)+'px)',opacity:.15}]:[{opacity:.9,transform:'translateX(0)'},{opacity:0,transform:'translateX(-10px)'}];
 const a=n.animate(frames,{duration:to?420:220,easing:'cubic-bezier(.2,.7,.2,1)'});a.onfinish=a.oncancel=()=>n.remove()
}
export function createEcosystem({read,select}){
 let current=null,continuous=false,selected=null,rows=new Map(),history=[],registryPage=null,registryAfter=null,registryBack=[],registryBusy=false,registryLoaded=false;
 const liveRoot=$('ecosystem'),search=$('flowSearch'),sort=$('flowSort');
 function detail(){
  const t=current?.map.get(selected);const el=$('flowDetail');
  if(liveRoot.classList.contains('flow-stale')){el.textContent='Last projection unavailable; current qualification evidence is unknown.';return}
  if(!t){el.textContent='Select a token to inspect its qualification evidence and relationship sensitivity.';return}
  const title=node('strong','',label(t)+' / '+(t.quoteSymbol||'—'));const state=node('div','',t.active?'QUALIFIED · research filter':(t.rejectionReasons??[]).join(' · ')||'Not qualified');
  const fdv=node('div','','FDV '+usd(t.fdvUsd)+' · Mark '+(t.priceStale?'STALE':finite(t.priceUsd)?'$'+t.priceUsd.toPrecision(5):'—'));const mint=node('div','',t.mint);
  el.replaceChildren(title,state,fdv,mint)
 }
 function choose(t){if(!t||liveRoot.classList.contains('flow-stale'))return;selected=t.mint;for(const [k,r] of rows)r.setAttribute('aria-pressed',String(k===selected));detail();if(['SOL','USDC'].includes(t.quoteSymbol))select(t);else select(null)}
 function render(events=[],animate=false){
  if(!current)return;
  const filter=search.value.trim().toLowerCase();const tokens=[...current.map.values()].filter(t=>!filter||[t.mint,t.name,t.symbol].some(x=>typeof x==='string'&&x.toLowerCase().includes(filter)));
  const score=t=>sort.value==='volume'?volume(t).value??-1:sort.value==='movement'?(t.priceStale||!finite(t.change5mPct)?-1:Math.abs(t.change5mPct)):t.lastSeenAt??0;
  tokens.sort((a,b)=>score(b)-score(a)||a.mint.localeCompare(b.mint));const wanted=new Set(tokens.map(t=>t.mint));
  const old=new Map();if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){for(const [k,r]of rows){const b=r.getBoundingClientRect();if(visible(b,r.closest('.token-scroll')))old.set(k,{rect:b,parent:r.parentElement,row:r})}}
  const eventByMint=new Map(events.map(e=>[e.mint,e]));let budget=24;
  for(const [k,r] of rows)if(!wanted.has(k)){if(old.has(k)&&eventByMint.get(k)?.kind==='LEFT_VIEW'&&budget-->0)ghost(r,old.get(k).rect,null);r.remove();rows.delete(k)}
  const obs=tokens.filter(t=>!t.active),qual=tokens.filter(t=>t.active);
  for(const [list,id] of [[obs,'observedTokens'],[qual,'qualifiedTokens']]){
   const parent=$(id);let cursor=parent.firstElementChild;
   for(const t of list){let r=rows.get(t.mint);if(!r){r=makeRow(t,choose);rows.set(t.mint,r)}patch(r,t,selected);
    if(r!==cursor)parent.insertBefore(r,cursor);cursor=r.nextElementSibling;
   }
  }
  for(const [k,r] of rows){if(budget<=0)break;const before=old.get(k),after=r.getBoundingClientRect();if(!visible(after,r.closest('.token-scroll'))||!r.animate||!animate||matchMedia('(prefers-reduced-motion: reduce)').matches)continue;
   const kind=eventByMint.get(k)?.kind;
   if(before&&before.parent!==r.parentElement){ghost(r,before.rect,after);r.animate([{opacity:.35,backgroundColor:'#25212c'},{opacity:1}],{duration:470});budget--}
   else if(kind==='ENTER_VIEW'&&!before){r.animate([{opacity:0,transform:'translateY(-7px)'},{opacity:1,transform:'translateY(0)'}],{duration:230});budget--}
   else if(before&&Math.abs(before.rect.top-after.top)>3){r.animate([{transform:'translateY('+ (before.rect.top-after.top)+'px)'},{transform:'translateY(0)'}],{duration:190});budget--}
  }
  $('observedCount').textContent=fmt(obs.length);$('qualifiedCount').textContent=fmt(qual.length);
  for(const [id,list]of [['observedEmpty',obs],['qualifiedEmpty',qual]]){$(id).hidden=list.length>0;$(id).textContent=filter?'No matching tokens':'No tokens in this lane'}
  if(!selected||!current.map.has(selected)){const next=qual[0]??obs.find(t=>['SOL','USDC'].includes(t.quoteSymbol));if(next)choose(next);else{selected=null;select(null)}}else{const t=current.map.get(selected);if(['SOL','USDC'].includes(t.quoteSymbol))select(t)}
  detail();if(registryPage)renderRegistry()
 }
 function update(result){
  const next=snapshot(result);
  if(!next||current&&(next.at<current.at||next.cursor<current.cursor)){
   continuous=false;liveRoot.classList.add('flow-stale');$('flowStatus').textContent='STALE / unavailable — retaining last snapshot; no transitions inferred';detail();if(registryPage)renderRegistry();select(null);return
  }
  const fresh=continuous&&current&&next.at>current.at&&next.at-current.at<=20000;
  const events=fresh?changes(current.map,next.map):[];
  current=next;continuous=true;liveRoot.classList.remove('flow-stale');
  $('flowStatus').textContent=fmt(next.map.size)+' recent tokens · '+fmt(next.indexed)+' indexed · '+new Date(next.at).toISOString().slice(11,19)+' UTC';
  if(events.length){const ordered=events.slice().sort((a,b)=>Number(!['QUALIFIED','RETURNED_TO_OBSERVATION'].includes(a.kind))-Number(!['QUALIFIED','RETURNED_TO_OBSERVATION'].includes(b.kind)));history=[...ordered.slice(0,6).map(e=>({at:next.at,txt:kinds[e.kind]+' · '+label(e.token),kind:e.kind})),...history].slice(0,6);const f=document.createDocumentFragment();for(const e of history)f.append(node('div',e.kind==='QUALIFIED'?'good':e.kind==='RETURNED_TO_OBSERVATION'?'warn':'',new Date(e.at).toISOString().slice(11,19)+' '+e.txt));$('flowChanges').replaceChildren(f)}
  else if(!fresh&&!history.length)$('flowChanges').textContent='Snapshot initialized; awaiting observed changes';
  render(events,!!fresh)
 }
 search.addEventListener('input',()=>render());sort.addEventListener('change',()=>render());
 function renderRegistry(){
  const f=document.createDocumentFragment();for(const entry of registryPage?.tokens??[]){const t=current?.map.get(entry.mint);const merged=t&&!liveRoot.classList.contains('flow-stale')?t:{...entry,active:null};const r=makeRow(merged,x=>{if(current?.map.has(x.mint)&&!liveRoot.classList.contains('flow-stale'))choose(current.map.get(x.mint));else $('flowDetail').textContent=label(x)+' · '+x.mint+' · Registry identity only; no current qualification or volume.'});patch(r,merged,selected);f.append(r)}$('registryRows').replaceChildren(f)
 }
 async function registryLoad(after=null,mint=null){
  if(registryBusy)return false;registryBusy=true;$('registryStatus').textContent='· loading';for(const id of ['registryPrev','registryNext','registryReload','registryFind'])$(id).disabled=true;
  let success=false;try{const r=await read('lifecycle/registry?limit=100'+(mint?'&mint='+encodeURIComponent(mint):after?'&after='+encodeURIComponent(after):''));
   if(!r.ok||!Array.isArray(r.data?.tokens)){$('registryStatus').textContent='· unavailable / not found; last page retained';return false}
   registryPage=r.data;registryAfter=after;registryLoaded=true;success=true;renderRegistry();$('registryStatus').textContent='· '+fmt(r.data.tokens.length)+' records · cursor '+fmt(r.data.projectionCursor);return true
  }finally{registryBusy=false;$('registryPrev').disabled=!registryBack.length;$('registryNext').disabled=!registryPage?.nextAfter;$('registryReload').disabled=false;$('registryFind').disabled=false}
 }
 $('registry').addEventListener('toggle',()=>{if($('registry').open&&!registryLoaded)registryLoad()});
 $('registryNext').addEventListener('click',async()=>{const next=registryPage?.nextAfter;if(!next)return;const prior=registryAfter;if(await registryLoad(next)){registryBack.push(prior);$('registryPrev').disabled=false}});
 $('registryPrev').addEventListener('click',async()=>{if(!registryBack.length)return;const prior=registryBack.at(-1);if(await registryLoad(prior)){registryBack.pop();$('registryPrev').disabled=!registryBack.length}});
 $('registryReload').addEventListener('click',()=>registryLoad(registryAfter));
 $('registryFind').addEventListener('click',async()=>{const mint=$('registryMint').value.trim();if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)){$('registryStatus').textContent='· enter a valid full mint address';return}if(await registryLoad(null,mint)){registryBack=[];$('registryPrev').disabled=true}});
 return {update}
}
