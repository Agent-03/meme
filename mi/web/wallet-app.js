const $=id=>document.getElementById(id);
const fmt=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(n):'—';
const usd=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n):'—';
const pct=n=>Number.isFinite(n)?fmt(n*100)+'%':'—';
const short=s=>typeof s==='string'?s.slice(0,8)+'…'+s.slice(-5):'—';
const date=n=>Number.isFinite(n)?new Date(n).toLocaleString():'—';
function node(tag,value,cl){const e=document.createElement(tag);if(value!==undefined)e.textContent=String(value);if(cl)e.className=cl;return e}
async function get(url){const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json()}
let offset=0,selected=null,listBusy=false,detailBusy=false,requestId=0;
const entries=new Map();
function stat(label,value){const d=node('div',undefined,'stat');d.append(node('small',label),node('strong',value));return d}
function row(a,b,c){const e=node('div',undefined,'row');e.append(node('span',a),node('span',b),node('span',c));return e}
async function refresh(){
 if(listBusy)return;listBusy=true;
 const initialOffset=offset,sort=$('sort').value;
 try{
  const [status,data]=await Promise.all([get('/api/mi/status'),get('/api/mi/wallets?sort='+sort+'&limit=50&offset='+initialOffset)]);
  if(initialOffset!==offset||sort!==$('sort').value)return;
  const w=status.walletIntelligence||{};
  $('walletCount').textContent=fmt(w.wallets);$('receiptCount').textContent=fmt(w.receipts);$('segmentCount').textContent=fmt(w.segments);
  $('capture').textContent=w.connected?'CONNECTED':'OFFLINE';
  const keep=new Set();
  for(const item of data.wallets){
   keep.add(item.wallet);let b=entries.get(item.wallet);
   if(!b){b=node('button',undefined,'wallet');b.type='button';b.addEventListener('click',()=>inspect(item.wallet));entries.set(item.wallet,b)}
   const label=short(item.wallet)+' · '+fmt(item.buys)+' B / '+fmt(item.sells)+' S';
   const value=usd(item.observedGrossVolumeUsd);
   const text=label+' | '+value;
   if(b.dataset.value!==text){b.dataset.value=text;b.replaceChildren(node('span',label),node('span',value))}
   b.classList.toggle('active',selected===item.wallet);b.title=item.wallet;
   $('walletList').append(b);
  }
  for(const [key,b] of entries)if(!keep.has(key)){b.remove();entries.delete(key)}
  $('prev').disabled=offset===0;$('next').disabled=data.wallets.length<50;$('page').textContent=String(offset/50+1);
 }catch{$('capture').textContent='API UNAVAILABLE'}finally{listBusy=false}
}
async function inspect(address){
 selected=address;$('address').value=address;const id=++requestId;detailBusy=true;
 $('selected').textContent=address;$('detailStatus').textContent='Reading observed receipts…';
 $('stats').replaceChildren();$('positions').replaceChildren();$('receipts').replaceChildren();
 try{
  const d=await get('/api/mi/wallet?address='+encodeURIComponent(address));if(id!==requestId)return;
  $('detailStatus').textContent=d.classification+' · '+d.note;
  $('stats').replaceChildren(...[
   ['Observations',fmt(d.observations)],['Tokens traded',fmt(d.activity?.distinctMints)],['Observed volume',usd(d.activity?.grossUsd)],
   ['Matched gross P&L',usd(d.observedGrossPnlUsd)],['Gross win rate',pct(d.observedWinRate)],['Gross profit factor',fmt(d.observedGrossProfitFactor)],
   ['Priced matched sales',fmt(d.pricedMatchedSells)],['Unmatched sales',fmt(d.unmatchedSells)],['Unpriced matches',fmt(d.unpricedMatches)],
   ['Ambiguous groups',fmt(d.ambiguousGroups)],['Open gross mark',usd(d.observedUnrealizedGrossUsd)],['Net P&L','UNVERIFIED']
  ].map(([l,v])=>stat(l,v)));
  $('positions').replaceChildren(...(d.positions||[]).map(p=>row(short(p.mint),p.status,usd(p.matchedGrossPnlUsd))));
  $('receipts').replaceChildren(...(d.recentReceipts||[]).map(r=>row(short(r.mint)+' · '+r.side.toUpperCase(),usd(r.grossUsd),date(r.chainAt))));
 }catch{if(id===requestId)$('detailStatus').textContent='Wallet not observed or local API unavailable.'}
 finally{if(id===requestId)detailBusy=false}
}
$('lookup').addEventListener('submit',e=>{e.preventDefault();inspect($('address').value.trim())});
$('sort').addEventListener('change',()=>{offset=0;void refresh()});
$('prev').addEventListener('click',()=>{offset=Math.max(0,offset-50);void refresh()});
$('next').addEventListener('click',()=>{offset+=50;void refresh()});
void refresh();setInterval(()=>{void refresh()},3000);
