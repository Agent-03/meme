// MI.2 — only verified token identities are rendered. No decorative market data.
const $=id=>document.getElementById(id);
const cards=new Map();
let latest=null,source='all',paused=false,lastError=false;
const usd=n=>Number.isFinite(n)?'$'+new Intl.NumberFormat('en-US',{
 notation:Math.abs(n)>=1000?'compact':'standard',
 maximumFractionDigits:Math.abs(n)>=1000?1:2}).format(n):'—';
const signed=n=>Number.isFinite(n)?(n>=0?'+':'')+n.toFixed(1)+'%':'—';
const count=n=>Number.isFinite(n)?n.toLocaleString():'—';
const age=t=>{
 if(!Number.isFinite(t))return 'Time unknown';
 const s=Math.max(0,Math.floor((Date.now()-t)/1000));
 if(s<60)return s+'s ago';
 if(s<3600)return Math.floor(s/60)+'m ago';
 if(s<86400)return Math.floor(s/3600)+'h ago';
 return Math.floor(s/86400)+'d ago';
};
function e(tag,cl,txt){
 const el=document.createElement(tag);if(cl)el.className=cl;
 if(txt!==undefined)el.textContent=String(txt);return el;
}
function set(el,text){if(el.textContent!==String(text))el.textContent=String(text)}
function metric(label){
 const box=e('div','metric'),key=e('span','metric-key',label),
  val=e('strong','metric-val','—');box.append(key,val);return {box,val};
}
function buildCard(token){
 const card=e('article','token-card');
 card.dataset.mint=token.mint;
 const head=e('div','token-head'),avatar=e('div','avatar'),
  fallback=e('span','avatar-letter','◈'),img=e('img','token-image');
 img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';img.hidden=true;
 img.onerror=()=>{img.hidden=true;fallback.hidden=false};
 avatar.append(fallback,img);
 const names=e('div','token-name'),title=e('div','token-title'),
  sym=e('strong','symbol','—'),name=e('span','name','Decoded token');
 title.append(sym,name);
 const mint=e('span','mint',token.mint.slice(0,7)+'…'+token.mint.slice(-6));
 names.append(title,mint);
 const venue=e('span','venue','ON-CHAIN');
 head.append(avatar,names,venue);
 const size=e('div','data-grid');
 const fields={};
 for(const field of [
  ['marketCapUsd','MARKET CAP'],
  ['fdvUsd','FDV'],
  ['liquidityUsd','LIQUIDITY'],
  ['volume5mUsd','VOLUME 5M']
 ]){
  const m=metric(field[1]);fields[field[0]]=m.val;size.append(m.box);
 }
 const flow=e('div','flow'),
  flows=e('div','flow-title'),flowName=e('span','','5-MINUTE ACTIVITY'),
  change=e('strong','change','—');
 flows.append(flowName,change);
 const counts=e('div','flow-counts'),
  buyWrap=e('span','buy-label','BUYS '),buys=e('b','buy-count','—'),
  sellWrap=e('span','sell-label','SELLS '),sells=e('b','sell-count','—');
 buyWrap.append(buys);sellWrap.append(sells);counts.append(buyWrap,sellWrap);
 const bar=e('div','volume-bar'),buyPart=e('span','buy-part'),
  sellPart=e('span','sell-part');bar.append(buyPart,sellPart);
 const hint=e('p','flow-note','Primary-pair transaction counts, not unique buyers or sellers.');
 flow.append(flows,counts,bar,hint);
 const footer=e('div','card-bottom'),
  stage=e('span','stage','RECEIVED'),fresh=e('span','fresh','—');
 const link=e('a','mint-link','View on-chain');
 link.target='_blank';link.rel='noopener noreferrer';
 footer.append(stage,fresh,link);
 const secondary=e('div','provider-note','IDENTITY: HELIUS · MARKET: UNKNOWN');
 card.append(head,size,flow,footer,secondary);
 card._fields={avatar,fallback,img,sym,name,mint,venue,fields,buys,sells,
  buyPart,sellPart,change,stage,fresh,link,secondary};
 return card;
}
function updateCard(card,t){
 const f=card._fields,m=t.market||{};
 set(f.sym,t.symbol||t.mint.slice(0,7));
 set(f.name,t.name||'Unlabeled token');
 set(f.mint,t.mint.slice(0,7)+'…'+t.mint.slice(-6));
 set(f.fallback,((t.symbol||t.name||'◈').trim().slice(0,1)||'◈').toUpperCase());
 const image=t.imageUrl;
 if(image&&/^https:\/\//i.test(image)){
  if(f.img.dataset.url!==image){f.img.dataset.url=image;f.img.hidden=false;
   f.fallback.hidden=true;f.img.src=image;f.img.alt=(t.name||'Token')+' artwork'}
 }else{f.img.hidden=true;f.fallback.hidden=false}
 set(f.venue,t.launchObserved?'NEW MINT':t.programs?.includes('pumpswap')?
  'PUMPSWAP':'PUMP.FUN');
 f.venue.classList.toggle('new',!!t.launchObserved);
 for(const key of Object.keys(f.fields))
  set(f.fields[key],usd(m[key]));
 const buys=Number.isSafeInteger(m.buys5m)?m.buys5m:null,
  sells=Number.isSafeInteger(m.sells5m)?m.sells5m:null;
 set(f.buys,count(buys));set(f.sells,count(sells));
 const total=buys!==null&&sells!==null?buys+sells:null;
 f.buyPart.style.width=total>0?(100*buys/total)+'%':'0%';
 f.sellPart.style.width=total>0?(100*sells/total)+'%':'0%';
 set(f.change,signed(m.change5mPct));
 f.change.className='change'+(Number.isFinite(m.change5mPct)?
  m.change5mPct>0?' up':m.change5mPct<0?' down':'':'');
 set(f.stage,t.launchObserved?'ON-CHAIN LAUNCH':'TOKEN BALANCE CHANGE');
 set(f.fresh,(t.launchObserved?'Created ':'Seen ')+age(t.seenAt));
 f.link.href=m.pair?'https://dexscreener.com/solana/'+m.pair:
  'https://solscan.io/token/'+t.mint;
 set(f.link,m.pair?'DEX Screener':'Solscan');
 const staleness=Number.isFinite(m.at)&&Date.now()-m.at>5*60*1000;
 set(f.secondary,'IDENTITY: HELIUS · MARKET: '+
  (m.source?'DEX SCREENER '+(staleness?'(STALE)':'(SNAPSHOT)'):'NOT AVAILABLE')+
  ' · RUG RISK: UNVERIFIED');
 card.dataset.market=m.source?'yes':'no';
}
function matches(t,query){
 const q=query.toLowerCase().trim();
 return (!q||[t.name,t.symbol,t.mint].some(v=>String(v||'').toLowerCase().includes(q)))&&
  (source==='all'||source==='market'&&!!t.market?.source||
   (t.programs||[]).includes(source));
}
function render(){
 if(!latest||paused)return;
 const query=$('search').value,sort=$('sort').value;
 let tokens=latest.tokens.filter(t=>matches(t,query));
 tokens.sort((a,b)=>sort==='marketcap'?
  (b.market?.marketCapUsd??-1)-(a.market?.marketCapUsd??-1):
  sort==='volume'?(b.market?.volume5mUsd??-1)-(a.market?.volume5mUsd??-1):
  (b.lastSeenAt||0)-(a.lastSeenAt||0));
 const grid=$('tokenGrid'),next=new Set();
 const fragment=document.createDocumentFragment();
 if(!tokens.length){
  const empty=e('div','empty');
  empty.append(e('div','radar-symbol','◎'),
   e('h2','',latest.total?'No matching decoded tokens':'Waiting for decoded tokens'),
   e('p','',latest.total?
    'Change the filter or search. Only successful transactions with verifiable token identities appear here.':
    'No confirmed token identities yet. This collector samples successful Pump.fun and PumpSwap transactions within your daily RPC budget.'),
   e('small','', 'UNKNOWN MARKET STATS ARE NEVER FABRICATED'));
  grid.replaceChildren(empty);
  for(const [mint] of cards)if(!next.has(mint))cards.delete(mint);
  return;
 }
 for(const t of tokens.slice(0,120)){
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t.mint))continue;
  let card=cards.get(t.mint);
  if(!card){card=buildCard(t);cards.set(t.mint,card)}
  updateCard(card,t);fragment.append(card);next.add(t.mint);
 }
 grid.replaceChildren(fragment);
 for(const [mint] of cards)if(!next.has(mint))cards.delete(mint);
}
async function refresh(){
 try{
  const responses=await Promise.all([
   fetch('/api/mi/tokens?limit=150',{cache:'no-store'}),
   fetch('/api/mi/status',{cache:'no-store'})
  ]);
  if(!responses.every(r=>r.ok))throw Error('SOURCE_UNAVAILABLE');
  const [t,s]=await Promise.all(responses.map(x=>x.json()));
  latest=t;
  set($('totalTokens'),count(t.total));
  const live=s.connectionState==='ACTIVE';
  $('captureState').className='capture'+(live?' online':' offline');
  set($('captureState'),(live?'● LIVE · ':'○ ')+s.connectionState.replaceAll('_',' '));
  set($('summary'),count(t.total)+' VERIFIED TOKEN IDENTITIES · '+
   count(t.counters?.decodedTransactions)+' DECODED TRANSACTIONS');
  const budget=s.quota?.dailyBudget;
  set($('snapshotTime'),budget?.paused?'DAILY HELIUS CAP REACHED · VIEW STILL AVAILABLE':
   'LAST REFRESH '+new Date().toLocaleTimeString());
  lastError=false;render();
 }catch{
  if(!lastError){set($('captureState'),'○ LOCAL DATA UNAVAILABLE');lastError=true}
 }
}
for(const button of document.querySelectorAll('[data-source]')){
 button.addEventListener('click',()=>{
  source=button.dataset.source;
  for(const b of document.querySelectorAll('[data-source]')){
   b.classList.toggle('active',b===button);
   b.setAttribute('aria-pressed',String(b===button));
  }render();
 });
}
$('search').addEventListener('input',render);
$('sort').addEventListener('change',render);
$('pause').addEventListener('click',()=>{
 paused=!paused;$('pause').classList.toggle('active',paused);
 $('pause').setAttribute('aria-pressed',String(paused));
 set($('pause'),paused?'▶ Resume':'⏸ Pause');
 if(!paused)render();
});
void refresh();
setInterval(()=>{void refresh()},3500);
