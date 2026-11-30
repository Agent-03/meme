const $=id=>document.getElementById(id);
const fmt=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(n):'—';
const usd=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n):'—';
const pct=n=>Number.isFinite(n)?fmt(n*100)+'%':'—';
const short=s=>typeof s==='string'?s.slice(0,8)+'…'+s.slice(-5):'—';
const date=n=>Number.isFinite(n)?new Date(n).toLocaleString():'—';
const quoteAmount=x=>{
 if(!x||!Number.isInteger(x.decimals)||x.decimals<0||x.decimals>18||!/^\d+$/.test(x.modalRaw))return '—';
 if(x.decimals===0)return x.modalRaw+' '+x.quote;
 const p=x.modalRaw.padStart(x.decimals+1,'0'),fraction=p.slice(-x.decimals).replace(/0+$/,'');
 return p.slice(0,-x.decimals)+(fraction?'.'+fraction:'')+' '+x.quote;
};
function node(tag,value,cl){const e=document.createElement(tag);if(value!==undefined)e.textContent=String(value);if(cl)e.className=cl;return e}
async function get(url){const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);return r.json()}
let offset=0,selected=null,listBusy=false,requestId=0,compareId=0;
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
 selected=address;$('refreshProfile').disabled=false;$('address').value=address;const id=++requestId;
 $('selected').textContent=address;$('detailStatus').textContent='Reading observed receipts…';
 $('stats').replaceChildren();$('positions').replaceChildren();$('receipts').replaceChildren();
 $('behavior').replaceChildren();$('patterns').replaceChildren();$('similar').replaceChildren();
 $('compare').disabled=true;compareId++;$('similarStatus').textContent='Descriptive comparison only. Not shared ownership or coordination evidence.';
 try{
  const d=await get('/api/mi/wallet?address='+encodeURIComponent(address));if(id!==requestId)return;
  $('detailStatus').textContent=d.classification+' · '+d.note;
  $('stats').replaceChildren(...[
   ['Observations',fmt(d.observations)],['Tokens traded',fmt(d.activity?.distinctMints)],['Observed volume',usd(d.activity?.grossUsd)],
   ['Matched gross P&L',usd(d.observedGrossPnlUsd)],['Gross win rate',pct(d.observedWinRate)],['Gross profit factor',d.profitFactorStatus==='NO_OBSERVED_LOSSES'?'No observed losses':fmt(d.observedGrossProfitFactor)],
   ['Priced matched sales',fmt(d.pricedMatchedSells)],['Unmatched sales',fmt(d.unmatchedSells)],['Unpriced matches',fmt(d.unpricedMatches)],
   ['Ambiguous groups',fmt(d.ambiguousGroups)],['Open gross mark',usd(d.observedUnrealizedGrossUsd)],['Net P&L','UNVERIFIED']
  ].map(([l,v])=>stat(l,v)));
  const b=d.behavior;
  if(b){
   const fixed=b.fixedSizing.byQuote[0],f=b.frequency,h=b.holding,e=b.entryTiming,c=b.capital;
   $('behavior').replaceChildren(...[
    ['Most repeated buy',quoteAmount(fixed)],
    ['Exact size repetition',fixed?pct(fixed.modalShare)+' · '+fixed.modalCount+'/'+fixed.buyObservations:'—'],
    ['Fixed-size pattern',fixed?.fixedSizeEvidence?'Observed': 'Not established'],
    ['Distinct transactions',fmt(f.distinctTransactions)],['Transactions / observed min',fmt(f.transactionsPerMinute)],['Median interval',f.intervalSeconds.median===null?'—':fmt(f.intervalSeconds.median)+' s'],
    ['Median matched holding',h.median===null?'—':fmt(h.median)+' s'],['Matched holding samples',fmt(h.samples)],['Matched sales < 60s',fmt(h.under60Seconds)],['Distinct tokens',fmt(b.diversification.distinctMints)],
    ['Largest token activity share',pct(b.diversification.largestMintTradeShare)],['Median known entry age',e.median===null?'Unknown':fmt(e.median)+' s'],['Known launch-age buys',e.samples+'/'+e.buyObservations],['Buys ≤ 30s from launch',e.samples?fmt(e.within30Seconds):'Unknown'],
    ['Buy-to-sell transitions',fmt(b.patterns.buyToSellTransitions)],['Side-switch share',pct(b.patterns.sideSwitchShare)],['Trade concentration (HHI)',fmt(b.diversification.tradeCountHhi)],['Buy capital concentration (HHI)',fmt(b.diversification.buyCapitalHhi)],
    ['Observed buy capital',usd(c.pricedBuyUsd)],['Observed sale proceeds',usd(c.pricedSellUsd)],['Gross sales / buys',fmt(c.sellToBuyGrossRatio)],
    ['Buy USD / observed min',usd(c.grossBuyUsdPerObservedMinute)],['Matched basis / buy USD',pct(c.matchedBasisShareOfBuyUsd)],['Ambiguous sequences',fmt(b.patterns.ambiguousSequences)]
   ].map(([l,v])=>stat(l,v)));
   $('patterns').replaceChildren(node('p','Three-trade motifs: '+(b.patterns.threeTradeMotifs.map(x=>x.pattern+' × '+x.count).join(' · ')||'No unambiguous repeated sequence'),'notice'),
    node('p','Quote fingerprints: '+(b.fixedSizing.byQuote.map(x=>quoteAmount(x)+' · '+x.modalCount+'/'+x.buyObservations+' buys').join(' | ')||'No buys'),'notice'),
    node('p','Observed activity only. Holding times refer to matched sales; entry age requires a native launch observed before receipt. Rates use within-segment observation spans.','notice'));
   $('compare').disabled=b.observations<10||b.observations>2000;
  }
  $('positions').replaceChildren(...(d.positions||[]).map(p=>row(short(p.mint),p.status,usd(p.matchedGrossPnlUsd))));
  $('receipts').replaceChildren(...(d.recentReceipts||[]).map(r=>row(short(r.mint)+' · '+r.side.toUpperCase(),usd(r.grossUsd),date(r.chainAt))));
 }catch{if(id===requestId)$('detailStatus').textContent='Wallet not observed or local API unavailable.'}
}
$('refreshProfile').addEventListener('click',()=>{if(selected)void inspect(selected)});
$('lookup').addEventListener('submit',e=>{e.preventDefault();inspect($('address').value.trim())});
$('sort').addEventListener('change',()=>{offset=0;void refresh()});
$('prev').addEventListener('click',()=>{offset=Math.max(0,offset-50);void refresh()});
$('next').addEventListener('click',()=>{offset+=50;void refresh()});
$('compare').addEventListener('click',async()=>{
 const address=selected,id=++compareId;if(!address)return;
 $('compare').disabled=true;$('similar').replaceChildren();$('similarStatus').textContent='Comparing bounded recent wallet sample…';
 try{
  const data=await get('/api/mi/wallet-similar?address='+encodeURIComponent(address));if(id!==compareId||selected!==address)return;
  $('similarStatus').textContent=data.candidatesExamined+' candidates examined · '+(data.comparableCandidates??0)+' comparable · descriptive, not ownership.';
  for(const m of data.matches){
   const button=node('button',short(m.wallet)+' · '+pct(m.similarity)+' similarity · '+m.dimensions+' features · '+m.sharedMints+' shared tokens','wallet');
   button.title=m.wallet;button.addEventListener('click',()=>inspect(m.wallet));$('similar').append(button);
   $('similar').append(node('p',(m.exactModalQuoteMatch?'Exact modal quote match · ':'')+m.components.map(c=>c.name+': '+pct(c.similarity)).join(' · '),'notice'));
  }
  if(!data.matches.length)$('similar').append(node('p','No comparable wallets in the bounded sample.','notice'));
 }catch{if(id===compareId)$('similarStatus').textContent='Comparison unavailable.'}
 finally{if(id===compareId&&selected===address)$('compare').disabled=false}
});
void refresh();setInterval(()=>{void refresh()},3000);
