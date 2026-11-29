// MI.2B — compact keyed token feed. DOM nodes persist across refreshes.
// Only newly inserted cards animate. Remote image URLs are never fabricated.
const $=id=>document.getElementById(id);
const cards=new Map();
let latest=null,source='all',paused=false,fetchBusy=false,lastError=false;
let liveSource=null,liveConnected=false,lastLiveReceipt=0;
const LIVE_REFRESH_MS=100;
const number=x=>Number.isFinite(x)?new Intl.NumberFormat('en-US').format(x):'—';
const fmtUsd=x=>Number.isFinite(x)?'$'+new Intl.NumberFormat('en-US',{
 notation:Math.abs(x)>=1000?'compact':'standard',
 maximumFractionDigits:Math.abs(x)>=1000?1:2}).format(x):'—';
const pct=x=>Number.isFinite(x)?(x>0?'+':'')+x.toFixed(1)+'%':'—';
const freshness=ms=>Number.isFinite(ms)?Math.max(0,(Date.now()-ms)/1000).toFixed(1)+'s':'—';
const age=ms=>{
 if(!Number.isFinite(ms))return '—';
 const sec=Math.max(0,Math.floor((Date.now()-ms)/1000));
 return sec<60?sec+'s':sec<3600?Math.floor(sec/60)+'m':
  sec<86400?Math.floor(sec/3600)+'h':Math.floor(sec/86400)+'d';
};
function el(tag,cl,value){
 const n=document.createElement(tag);if(cl)n.className=cl;
 if(value!==undefined)n.textContent=String(value);return n;
}
function text(node,value){const v=String(value);if(node.textContent!==v)node.textContent=v}
function imageAlternates(uri){
 if(typeof uri!=='string'||!uri.startsWith('https://'))return [];
 try{
  const u=new URL(uri),result=[u.href];
  if(['/ipfs/','/ipfs'].some(path=>u.pathname.startsWith(path))&&
   ['ipfs.io','gateway.pinata.cloud','pump.mypinata.cloud','nftstorage.link','cf-ipfs.com','ipfs.filebase.io','dweb.link','w3s.link'].includes(u.hostname)){
   const hosts=['ipfs.io','gateway.pinata.cloud','dweb.link','nftstorage.link'];
   for(const h of hosts){
    if(h!==u.hostname){
     const copy=new URL(u.href);copy.hostname=h;result.push(copy.href)
    }
   }
  }
  return result;
 }catch{return []}
}
function imageFor(box,token){
 const f=box._refs;
 const first=token.imageUrl||null,
  alternative=token.marketImageUrl||token.market?.imageUrl;
 const sources=[...new Set([
  ...imageAlternates(first),...imageAlternates(alternative)
 ])];
 const key=sources.join('|');
 if(key===f.imageKey&&(!f.imageRetryAt||Date.now()<f.imageRetryAt))return;
 f.imageKey=key;f.candidates=sources;f.imageIndex=0;f.imageRetryAt=0;
 box.hidden=true;f.img.hidden=true;f.fallback.hidden=false;f.img.removeAttribute('src');
 if(!sources.length)return;
 f.img.alt=(token.name||token.symbol||'Token')+' image';
 f.img.src=sources[0];
}
function tryImageFallback(f){
 f.card.hidden=true;f.imageIndex++;
 if(f.imageIndex<f.candidates.length){
  f.img.hidden=true;f.fallback.hidden=false;
  f.img.src=f.candidates[f.imageIndex];
 }else{
  f.img.hidden=true;f.fallback.hidden=false;
  f.imageRetryAt=Date.now()+120000;
 }
}
function makeCard(t){
 const card=el('article','token-card');card.dataset.mint=t.mint;card.hidden=true;
 const header=el('div','token-head'),avatar=el('div','avatar'),
  fallback=el('span','avatar-letter','◈'),img=el('img','token-image');
 img.loading='eager';img.decoding='async';img.referrerPolicy='no-referrer';
 img.hidden=true;
 const f={fallback,img,card,candidates:[],imageIndex:0,imageKey:null};
 img.onload=()=>{
  if(img.naturalWidth>0){f.imageRetryAt=0;img.hidden=false;fallback.hidden=true;card.hidden=false}
  else tryImageFallback(f);
 };
 img.onerror=()=>tryImageFallback(f);
 avatar.append(fallback,img);
 const identity=el('div','token-name'),title=el('div','token-title'),
  symbol=el('strong','symbol','—'),name=el('span','name','—'),
  mint=el('span','mint',t.mint.slice(0,8)+'…'+t.mint.slice(-5));
 title.append(symbol,name);identity.append(title,mint);
 const verified=el('span','venue','REPORTED');
 header.append(avatar,identity,verified);
 const primary=el('div','compact-main'),
  capKey=el('span','metric-key','MARKET CAP'),
  cap=el('strong','big-cap','—'),change=el('span','change','—');
 primary.append(capKey,cap,change);
 const meta=el('div','compact-data'),
  liq=el('strong','','—'),vol=el('strong','','—'),
  fdv=el('strong','','—');
 for(const [label,node] of [['LIQ',liq],['VOL 5M',vol],['FDV',fdv]]){
  const item=el('div','compact-item');item.append(el('span','metric-key',label),node);
  meta.append(item);
 }
 const activity=el('div','activity-bar'),buys=el('strong','buy','—'),
  sells=el('strong','sell','—'),bar=el('div','ratio'),
  buyBar=el('span','ratio-buy'),sellBar=el('span','ratio-sell');
 bar.append(buyBar,sellBar);
 const buy=el('span','', 'BUYERS '),sell=el('span','','SELLERS ');
 buy.append(buys);sell.append(sells);activity.append(buy,bar,sell);
 const footer=el('div','mini-footer'),
  seen=el('span','seen','—'),watch=el('button','watch','☆ Watch'),
  link=el('a','explorer','↗');
 link.target='_blank';link.rel='noopener noreferrer';
 watch.type='button';watch.title='Monitor repeated market snapshots';
 watch.addEventListener('click',async()=>{
  if(watch.disabled)return;
  watch.disabled=true;
  const want=!card._watching;
  try{
   const response=await fetch('/api/mi/watch',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({mint:t.mint,watching:want})
   });
   if(!response.ok)throw Error('Watch request rejected');
   card._watching=want;
   if(latest){
    const token=latest.tokens.find(x=>x.mint===t.mint);
    if(token)token.watching=want;
   }
   setWatchButton(watch,want);
  }catch{ text($('snapshotTime'),'WATCH PREFERENCE NOT SAVED'); }
  finally{watch.disabled=false}
 });
 footer.append(seen,watch,link);
 const flowNote=el('p','flow-note compact-flow-note','5M DISTINCT PARTICIPANTS');
 const provider=el('p','source-note','MARKET DATA UNKNOWN');
 card.append(header,primary,meta,activity,flowNote,footer,provider);
 card._refs=Object.assign(f,{symbol,name,mint,verified,capKey,cap,change,liq,vol,fdv,
  buys,sells,buyBar,sellBar,flowNote,seen,watch,link,provider});
 return card;
}
function setWatchButton(button,yes){
 button.classList.toggle('watching',yes);
 text(button,yes?'★ Watching':'☆ Watch');
 button.setAttribute('aria-pressed',String(yes));
}
function patchCard(card,t){
 const f=card._refs,m=t.market||{};
 text(f.symbol,t.symbol||t.mint.slice(0,7));
 text(f.name,t.name||'Unnamed token');
 text(f.mint,t.mint.slice(0,7)+'…'+t.mint.slice(-6));
 text(f.fallback,(t.symbol||t.name||'◈').trim().slice(0,1).toUpperCase()||'◈');
 const isVerified=!!t.verifiedOnchain||!!t.launchObserved&&
  t.identification==='VERIFIED_PUMP_CREATE_INSTRUCTION';
 text(f.verified,isVerified?'✓ VERIFIED':'REPORTED');
 f.verified.classList.toggle('new',isVerified);
 text(f.capKey,'MARKET CAP (USD)');
 text(f.cap,fmtUsd(m.marketCapUsd));
 text(f.change,pct(m.change5mPct));
 f.change.className='change'+(Number.isFinite(m.change5mPct)?
  m.change5mPct>0?' up':m.change5mPct<0?' down':'':'');
 text(f.liq,fmtUsd(m.liquidityUsd));
 text(f.vol,fmtUsd(m.volume5mUsd));
 text(f.fdv,fmtUsd(m.fdvUsd));
 const flow=t.buyerSnapshot||{};
 const buy=Number.isSafeInteger(flow.buyers5m)?flow.buyers5m:null,
  sell=Number.isSafeInteger(flow.sellers5m)?flow.sellers5m:null;
 text(f.flowNote,'DISTINCT BUYERS / SELLERS 5M · GECKOTERMINAL');
 text(f.buys,number(buy));text(f.sells,number(sell));
 const n=buy!==null&&sell!==null?buy+sell:0;
 f.buyBar.style.width=n?(buy/n*100)+'%':'0%';
 f.sellBar.style.width=n?(sell/n*100)+'%':'0%';
 text(f.seen,age(t.seenAt)+' ago · '+(t.programs?.includes('pumpswap')?
  'PumpSwap':'Pump.fun'));
 card._watching=!!t.watching;
 setWatchButton(f.watch,card._watching);
 f.link.href=m.pair?'https://dexscreener.com/solana/'+m.pair:
  'https://solscan.io/token/'+t.mint;
 f.link.title='Open token in '+(m.pair?'DEX Screener':'Solscan');
 const stale=Number.isFinite(m.at)&&Date.now()-m.at>30000;
 text(f.provider,(isVerified?'ON-CHAIN VERIFIED':'PROVIDER ANNOUNCED')+
  ' · '+(m.source?(stale?'STALE DEX SNAPSHOT':'DEX PAIR SNAPSHOT'):
   'MARKET DATA UNAVAILABLE')+' · MARKET '+freshness(m.at)+' · BUYERS '+freshness(t.buyerSnapshot?.at));
 imageFor(card,t);
}
function matches(t,query){
 const q=query.toLowerCase().trim();
 return (!q||[t.name,t.symbol,t.mint].some(v=>
   String(v||'').toLowerCase().includes(q)))&&
  (source==='all'||source==='market'&&!!t.market?.source||
   source==='watching'&&!!t.watching||
   (t.programs||[]).includes(source));
}
function render(){
 if(!latest||paused)return;
 const grid=$('tokenGrid'),query=$('search').value,
  sort=$('sort').value;
 const now=Date.now(),settings=latest.activeSettings||{};
 const tokens=latest.tokens.filter(t=>t.activity?.eligible&&
  now-t.market?.at<=(settings.maxMarketAgeMs||30000)&&
  now-t.buyerSnapshot?.at<=(settings.maxBuyerAgeMs||120000)&&
  now-t.movement?.at<=(settings.maxMovementAgeMs||90000)&&matches(t,query));
 tokens.sort((a,b)=>sort==='marketcap'?
  (b.market?.marketCapUsd??-1)-(a.market?.marketCapUsd??-1):
  sort==='volume'?(b.market?.volume5mUsd??-1)-(a.market?.volume5mUsd??-1):
  (b.lastSeenAt||0)-(a.lastSeenAt||0));
 const visible=tokens.slice(0,150).filter(t=>
  /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t.mint));
 if(!visible.length){
  if(!grid.firstElementChild||!grid.firstElementChild.classList.contains('empty')){
   const placeholder=el('div','empty');
   placeholder.append(el('div','radar-symbol','◎'),
    el('h2','','No tokens in this view'),
    el('p','','Waiting for moving tokens with USD market cap, volume, artwork and distinct buyer evidence.'));
   grid.replaceChildren(placeholder);
   cards.clear();
  }return;
 }
 const valid=new Set(visible.map(x=>x.mint));
 // Keep the exact same DOM nodes, image elements and card state.
 // Reorder only when the ordering truly differs.
 for(let i=0;i<visible.length;i++){
  const t=visible[i];let card=cards.get(t.mint);
  if(!card){card=makeCard(t);cards.set(t.mint,card)}
  patchCard(card,t);
  const existing=grid.children[i];
  if(existing!==card)grid.insertBefore(card,existing||null);
 }
 for(const child of [...grid.children]){
  if(!valid.has(child.dataset.mint))child.remove();
 }
 for(const mint of cards.keys())if(!valid.has(mint))cards.delete(mint);
}
function acceptFrame(t,s){
 latest=t;lastLiveReceipt=Date.now();lastError=false;
 text($('totalTokens'),number(t.activeTotal));
 const announced=s.launchFeed?.state==='SUBSCRIBED';
 $('captureState').className='capture'+(announced?' online':' offline');
 text($('captureState'),announced?'● LAUNCH FEED LIVE':
  s.launchFeed?.state||'LAUNCH SOURCE OFFLINE');
 text($('summary'),number(t.activeTotal)+' QUALIFIED · '+number(t.total)+' RETAINED · '+
  number(t.pipeline?.withMarket)+' WITH MARKET · '+
  number(t.pipeline?.withBuyerEvidence)+' WITH BUYERS · '+number(t.imageCoverage?.withImageUrl)+' WITH ART');
 text($('snapshotTime'),s.quota?.dailyBudget?.paused?
  'HELIUS DAILY BUDGET REACHED · LAUNCH FEED MAY CONTINUE':
  (liveConnected?'100MS LOCAL STREAM':'LOCAL SNAPSHOT FALLBACK')+' · SOURCE AGES ON CARDS');
 render();
}
async function refresh(){
 if(fetchBusy||liveConnected)return;fetchBusy=true;
 try{
  const [a,b]=await Promise.all([
   fetch('/api/mi/tokens?active=1&limit=150',{cache:'no-store'}),
   fetch('/api/mi/status',{cache:'no-store'})
  ]);
  if(!a.ok||!b.ok)throw Error('LOCAL_FEED_UNAVAILABLE');
  const [t,s]=await Promise.all([a.json(),b.json()]);
  if(!liveConnected)acceptFrame(t,s);
 }catch{
  if(!liveConnected&&!lastError){text($('captureState'),'○ LOCAL FEED OFFLINE');lastError=true}
 }finally{fetchBusy=false}
}
function connectLive(){
 if(typeof EventSource!=='function')return;
 liveSource=new EventSource('/api/mi/live');
 liveSource.onopen=()=>{liveConnected=true};
 liveSource.onmessage=e=>{
  try{
   const frame=JSON.parse(e.data);
   if(!Array.isArray(frame.tokens?.tokens)||!frame.status)return;
   liveConnected=true;acceptFrame(frame.tokens,frame.status);
  }catch{}
 };
 liveSource.onerror=()=>{
  liveConnected=false;
  text($('snapshotTime'),'LOCAL STREAM RECONNECTING · SOURCE AGES ON CARDS');
  void refresh();
 };
}
function localTick(){
 if(!latest||paused)return;
 // Expiry and age labels keep moving even if no fresh provider values arrive.
 // Render patches existing cards only, and never substitutes invented ticks.
 render();
}
for(const button of document.querySelectorAll('[data-source]')){
 button.addEventListener('click',()=>{
  source=button.dataset.source;
  for(const tab of document.querySelectorAll('[data-source]')){
   tab.classList.toggle('active',tab===button);
   tab.setAttribute('aria-pressed',String(tab===button))
  }render()
 });
}
$('search').addEventListener('input',render);
$('sort').addEventListener('change',render);
$('pause').addEventListener('click',()=>{
 paused=!paused;$('pause').classList.toggle('active',paused);
 $('pause').setAttribute('aria-pressed',String(paused));
 text($('pause'),paused?'▶ Resume':'⏸ Pause');
 if(!paused)render()
});
connectLive();void refresh();
setInterval(localTick,LIVE_REFRESH_MS);
setInterval(()=>void refresh(),1000);
