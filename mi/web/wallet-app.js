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
let watching=new Set(),research=null,watchBusy=false,watchRevision=0;
async function post(url,data){const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()}
function watchLabel(){const b=$('watchWallet');b.disabled=!selected||watchBusy;b.textContent=watching.has(selected)?'Unwatch':'Watch'}
function researchRows(mode,r){
 if(mode==='history')return (r.history?.targets||[]).map(w=>({wallet:w.wallet,subtitle:(w.enabled?'Tracking':'Paused')+' · '+fmt(w.evidence)+' / '+fmt(w.signatures)+' receipts',value:w.reason}));
 if(mode==='watch')return r.watch.map(w=>({wallet:w.wallet,subtitle:w.lastSeen?'Last seen '+date(w.lastSeen):'Awaiting observations',value:'WATCHED'}));
 if(mode==='clusters')return r.clusters.flatMap((g,i)=>g.members.map(wallet=>({wallet,subtitle:'Cluster '+(i+1)+' · '+g.members.length+' members',value:pct(g.minimumSimilarity)+' min similarity'})));
 return (r[mode]||[]).map(w=>({wallet:w.wallet,subtitle:fmt(w.observations)+' receipts · '+fmt(w.mints)+' tokens',
  value:mode==='whales'?usd(w.whale?.usd)+' gross':mode==='systematic'?quoteAmount(w.fixedSize):mode==='fast'?fmt(w.rate)+' tx/min':usd(w.qualification?.grossPnlUsd)+' gross'}));
}
async function refresh(){
 if(listBusy)return;listBusy=true;
 const initialOffset=offset,initialWatchRevision=watchRevision,sort=$('sort').value,standard=['recent','volume'].includes(sort);
 try{
  const [status,r,data]=await Promise.all([get('/api/mi/status'),get('/api/mi/wallet-research'),standard?get('/api/mi/wallets?sort='+sort+'&limit=50&offset='+initialOffset):Promise.resolve(null)]);
  if(initialOffset!==offset||sort!==$('sort').value)return;
  research=r;if(initialWatchRevision===watchRevision&&!watchBusy)watching=new Set(r.watch.map(w=>w.wallet));watchLabel();
  const w=status.walletIntelligence||{};
  $('walletCount').textContent=fmt(w.wallets);$('receiptCount').textContent=fmt(w.receipts);
  $('indexedCount').textContent=fmt(r.scannedWallets);$('indexProgress').value=r.progress?.percent??0;const perf=r.performance||{};$('indexDetail').textContent=fmt(r.progress?.percent)+'% · snapshot '+fmt(Math.round((r.snapshotAgeMs??0)/1000))+'s old · '+fmt(r.progress?.pending)+' pending · '+fmt(perf.activeWorkers)+'/'+fmt(perf.workers)+' workers · '+fmt(perf.completed)+' completed · '+fmt(perf.errors)+' errors · history '+fmt(r.history?.tracked)+' wallets / '+fmt(r.history?.evidenceRecords)+' evidence';$('indexedCount').title='Current profiles / total: '+fmt(r.scannedWallets)+' / '+fmt(r.totalWallets)+'; previously indexed: '+fmt(r.indexedEver)+'; history-limit exclusions: '+fmt(r.historyLimitExcluded);$('qualifiedCount').textContent=fmt(r.qualifiedWallets);
  $('queueCount').textContent=fmt(r.reconciliation.jobs.find(x=>x.status==='PENDING')?.n||0);$('queueCount').title=r.reconciliation.jobs.map(x=>x.status+': '+x.n).join(' · ');
  $('capture').textContent=w.connected?'CONNECTED':'OFFLINE';
  const h=r.history||{},rr=h.recovery,focus=rr?.focus;
  $('historyProgress').value=focus?.listed?100*focus.evidence/focus.listed:0;
  $('recoveryDetail').textContent=rr?'Focus '+fmt(focus?.evidence)+' / '+fmt(focus?.listed)+' · '+fmt(rr.rollingTransactionsPerSecond??rr.transactionsPerSecond)+' tx/s (60s) · '+fmt(rr.focusInflight)+' focus · '+fmt(rr.inflight)+' / '+fmt(rr.effectiveConcurrency??rr.concurrency)+' requests · '+fmt(rr.pending)+' queued · '+fmt(rr.orderedSignatures)+' ordered · '+fmt(rr.ownedAccountObservations)+' owned accounts · '+(rr.fullSupported?'FULL PAGES':rr.batchSupported?'BATCH FALLBACK':'SINGLE FALLBACK')+(rr.discoveryPaused?' · signature discovery paused':'')+' · '+fmt(rr.avgNetworkMs)+' ms RPC / '+fmt(rr.avgIngestMs)+' ms ingest'+(rr.lastErrorReason?' · '+rr.lastErrorReason:rr.lastIssue?' · '+rr.lastIssue:''):'Historical recovery unavailable';
  const replay=h.reprocessing; $('replayProgress').value=replay?.percent??0;
  $('replayDetail').textContent=replay?'Local evidence · '+replay.state+' · '+fmt(replay.finished)+' / '+fmt(replay.totalQueued)+' queued jobs · '+fmt(replay.pending)+' pending · '+fmt(replay.unresolved)+' unresolved · '+fmt(replay.rollingRecordsPerSecond)+' records/s (60s) · '+fmt(replay.activeWorkers)+' / '+fmt(replay.workers)+' workers'+(replay.seedingComplete?'':' · scanning retained history')+(replay.stalled?' · NO RECENT PROGRESS':'')+' · '+fmt(replay.timeouts)+' timeouts':'Local migration unavailable';
  $('focusWallet').disabled=!focus?.wallet;
  const allItems=standard?data.wallets.map(x=>({wallet:x.wallet,subtitle:fmt(x.buys)+' B / '+fmt(x.sells)+' S',value:usd(x.observedGrossVolumeUsd)})):researchRows(sort,r);
  const items=standard?allItems:allItems.slice(initialOffset,initialOffset+50);
  $('listNote').textContent=standard?'Observed native participants':sort==='leaderboard'?'Gross research candidates, not verified winners':sort==='clusters'?'Approximate population-wide search · '+fmt(r.clustering?.eligibleProfiles)+' eligible at snapshot · no ownership links':sort==='whales'?'Gross transaction buy events ≥ $1,000; reconcile to inspect balances':sort==='watch'?'Monitored through existing native observations':'Descriptive research patterns';
  const keep=new Set();
  for(const [index,item] of items.entries()){
   keep.add(item.wallet);let b=entries.get(item.wallet);
   if(!b){b=node('button',undefined,'wallet');b.type='button';b.addEventListener('click',()=>inspect(item.wallet));entries.set(item.wallet,b)}
   const label=short(item.wallet),value=item.value,text=label+'|'+item.subtitle+'|'+value+'|'+watching.has(item.wallet);
   if(b.dataset.value!==text){b.dataset.value=text;const left=node('span',undefined,'wallet-text');left.append(node('strong',label+(watching.has(item.wallet)?' ★':'')),node('small',item.subtitle));b.replaceChildren(left,node('span',value,'wallet-value'))}
   b.classList.toggle('active',selected===item.wallet);b.title=item.wallet;
   const target=$('walletList').children[index];if(target!==b)$('walletList').insertBefore(b,target||null);
  }
  for(const [key,b] of entries)if(!keep.has(key)){b.remove();entries.delete(key)}
  $('prev').disabled=offset===0;$('next').disabled=standard?items.length<50:initialOffset+50>=allItems.length;$('page').textContent=standard?String(offset/50+1):String(offset/50+1)+' · '+fmt(allItems.length)+' results';
 }catch{$('capture').textContent='API UNAVAILABLE'}finally{listBusy=false}
}
let historyId=0,historyBusy=false,historyTracking=false;
const solRaw=x=>typeof x==='string'&&/^-?\d+$/.test(x)?(Number(x)/1e9).toLocaleString('en-US',{maximumFractionDigits:9})+' SOL':'—';
async function refreshHistory(){
 const address=selected,id=++historyId;if(!address)return;
 $('refreshHistory').disabled=true;
 try{
  const response=await fetch('/api/mi/wallet-history?address='+encodeURIComponent(address),{cache:'no-store'});
  if(id!==historyId||selected!==address)return;
  if(response.status===404){historyTracking=false;$('trackHistory').textContent='Track history';$('historyStatus').textContent='Not tracked. Enable finalized address history recovery.';return}
  if(!response.ok)throw Error('HTTP '+response.status);const d=await response.json();if(id!==historyId||selected!==address)return;
  historyTracking=!!d.target?.enabled;$('trackHistory').textContent=historyTracking?'Pause tracking':'Track history';
  $('historyStatus').textContent=(d.analysisCurrent?'Current analysis':'Awaiting current analysis')+' · '+(d.providerRangeCoverage?fmt(d.providerRangeCoverage.completed)+' / '+fmt(d.providerRangeCoverage.ranges)+' full ranges completed':'Standard address history')+' · '+fmt(d.target?.gaps)+' anchor gaps recorded · '+(d.note||'Partial address history only.');
  $('historyStats').replaceChildren(...[['Listed signatures',fmt(d.listedSignatures)],['Recovered evidence',fmt(d.recoveredRecords)],['Cash-flow candidates',fmt(d.cashFlowCandidates)],['Mediated candidates',fmt(d.mediated?.candidates)],['Mediated matched sales',fmt(d.mediated?.matchedSales)],['Mediated account P&L',solRaw(d.mediated?.matchedAccountCashPnlLamports)],['Third-party fee sensitivity',solRaw(d.mediated?.matchedAfterThirdPartyNetworkFeeSensitivityLamports)],['Observed third-party fees',solRaw(d.mediated?.observedThirdPartyNetworkFeesLamports)],['Execution programs',fmt(d.mediated?.executors?.length)],['Distinct fee payers',fmt(d.mediated?.feePayers?.length)],['Top qualification reason',Object.entries(d.mediated?.qualificationReasons||{}).sort((a,b)=>b[1]-a[1])[0]?.[0]||'—'],['Matched sales',fmt(d.matchedSales)],['Unknown sales',fmt(d.unknownSales)],['Unknown opening basis',fmt(d.unknownOpeningBasis)],['Unclassified disposals',fmt(d.unclassifiedDisposals)],['Isolated swap P&L',solRaw(d.matchedCashFlowPnlLamports)],['After all observed failed fees',solRaw(d.matchedAfterAllObservedFailedFeesLamports)],['Transfer-inclusive P&L',solRaw(d.inclusiveCashFlow?.matchedCashFlowPnlLamports)],['External native transfers',solRaw(d.externalTransferLamports)],['Network fees',solRaw(d.networkFeesLamports)],['Failed transaction fees',solRaw(d.failedTransactionFeesLamports)],['Inventory discontinuities',fmt(d.discontinuities)],['Partial transactions',fmt(d.partialTransactions)],['Same-slot ambiguity',fmt(d.ambiguousTransactions)],['Canonical order',fmt(d.canonicalOrderedTransactions)],['Matched purchase cash',solRaw(d.matchedPurchaseCashLamports)],['Matched sale cash',solRaw(d.matchedSaleCashLamports)],['Unknown network fees',fmt(d.unknownNetworkFees)],['Net P&L','UNVERIFIED']].map(([l,v])=>stat(l,v)));
  const f=d.historyFingerprint||{};$('historyFingerprint').replaceChildren(...[['Buys',fmt(f.buys)],['Sells',fmt(f.sells)],['Mediated buys',fmt(f.mediatedBuys)],['Mediated sells',fmt(f.mediatedSells)],['Mints',fmt(f.distinctMints)],['Reentry transitions',fmt(f.reentryTransitions)],['Repeated buy mints',fmt(f.repeatedBuyMints)],['Modal quote',solRaw(f.modalQuoteLamports)],['Modal share',pct(f.modalBuyShare)],['Median hold (s)',fmt(f.medianMatchedHoldingSeconds)],['Median interval (s)',fmt(f.medianIntervalSeconds)]].map(([l,v])=>stat(l,v)));
  const v=d.validation;$('historyValidation').replaceChildren(...(v?[['Status',v.status],['Deadline',date(v.deadlineAt)],['Sample',fmt(v.sample)+'/20'],['Nominal alpha',v.alpha],['p-value',v.pValue??'—'],['Scientific edge','UNVERIFIED']]:[['Status','Not selected']]).map(([l,v])=>stat(l,v)));
  $('historyOutcomes').replaceChildren(...(d.recentOutcomes||[]).map(x=>row(short(x.mint),solRaw(x.pnlLamports),fmt(x.holdingSeconds)+' s')));
 }catch{if(id===historyId)$('historyStatus').textContent='History API unavailable.'}
 finally{if(id===historyId&&address===selected){$('refreshHistory').disabled=false;$('trackHistory').disabled=historyBusy}}
}
let reconId=0;
async function refreshRecon(){
 const address=selected,id=++reconId;if(!address)return;
 $('refreshRecon').disabled=true;
 try{
  const d=await get('/api/mi/wallet-reconciliation?address='+encodeURIComponent(address));
  if(id!==reconId||address!==selected)return;
  $('reconStatus').textContent=d.records.length+' confirmed transaction records · transaction-wide account changes only.';
  $('recon').replaceChildren(...d.records.map(r=>{
   const card=node('div',undefined,'recon-card');
   card.append(node('strong',short(r.signature)+' · slot '+r.slot),node('p','Native lamport change: '+(r.walletNativeLamportDelta??'Unknown')),
    node('p','Network fee (wallet payer): '+(r.networkFeeLamports??'Not attributed')+' lamports'),
    node('p','Token deltas: '+(r.tokenDeltas.map(x=>short(x.mint)+' '+x.delta+' raw (decimals '+x.decimals+')').join(' | ')||'None attributed')),
    node('p',r.tokenEvidencePartial?'Partial token balance evidence':'Token account balance evidence present','notice'),node('p',r.note,'notice'));
   for(const x of r.observedFlowComparison?.flows||[])card.append(node('p',short(x.mint)+' · observed '+x.observedNetRaw+' / balance '+(x.confirmedNetRaw??'Unknown')+' raw · '+x.status));
   return card;
  }));
  if(!d.records.length)$('recon').append(node('p','No confirmed account changes yet. Request verification from a receipt or wait for automatic enrichment.','notice'));
 }catch{if(id===reconId)$('reconStatus').textContent='Reconciliation unavailable.'}
 finally{if(id===reconId&&address===selected)$('refreshRecon').disabled=false}
}
async function inspect(address){
 selected=address;historyId++;historyTracking=false;$('trackHistory').disabled=true;$('refreshHistory').disabled=false;$('historyStatus').textContent='Awaiting history inspection';for(const id of ['historyStats','historyFingerprint','historyValidation','historyOutcomes'])$(id).replaceChildren();watchLabel();$('refreshProfile').disabled=false;$('refreshRecon').disabled=false;reconId++;$('recon').replaceChildren();$('qualification').replaceChildren();$('forward').replaceChildren();$('address').value=address;const id=++requestId;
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
  const q=d.research?.qualification;
  if(q)$('qualification').replaceChildren(...[['Status',q.status],['Matched sales',fmt(q.pricedMatchedSells)],['Matched tokens',fmt(q.matchedMints)],['Sale match share',pct(q.matchShare)],['Earlier gross P&L',usd(q.earlyGrossUsd)],['Later gross P&L',usd(q.lateGrossUsd)],['New-mint holdout',fmt(q.holdoutNewMints)],['Exploratory sign p',Number.isFinite(q.exploratorySignP)?q.exploratorySignP.toPrecision(3):'—'],...Object.entries(q.gates).map(([k,v])=>[k,v?'Pass':'Not met'])].map(([l,v])=>stat(l,v)));
  const fw=d.forward;
  $('forward').replaceChildren(...(fw?[['Status',fw.status],['Selected',date(fw.selectedAt)],['Future receipts',fmt(fw.futureReceipts)],['New-mint outcomes',fmt(fw.first20MintOutcomes)+'/20'],['Gross P&L',usd(fw.grossPnlUsd)],['Exploratory sign p',Number.isFinite(fw.exploratorySignP)?fw.exploratorySignP.toPrecision(3):'—']]:[['Status',d.researchIndexCurrent?'Not selected':'Awaiting current index']]).map(([l,v])=>stat(l,v)));
  const b=d.behavior;
  if(b){
   const fixed=b.fixedSizing.byQuote[0],f=b.frequency,h=b.holding,e=b.entryTiming,c=b.capital;
   $('behavior').replaceChildren(...[
    ['Most repeated buy',quoteAmount(fixed)],
    ['Exact size repetition',fixed?pct(fixed.modalShare)+' · '+fixed.modalCount+'/'+fixed.buyObservations:'—'],
    ['Fixed-size discovery',d.research?.systematic?'Observed across signatures': 'Not established'],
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
  $('receipts').replaceChildren(...(d.recentReceipts||[]).map(r=>{
   const line=row(short(r.mint)+' · '+r.side.toUpperCase(),usd(r.grossUsd),date(r.chainAt));
   const btn=node('button','Verify transaction');btn.type='button';
   btn.addEventListener('click',async()=>{btn.disabled=true;try{await post('/api/mi/wallet-reconcile',{wallet:address,signature:r.signature});btn.textContent='Requested / recorded'}catch{btn.textContent='Retry';btn.disabled=false}});
   line.lastChild.append(document.createElement('br'),btn);return line;
  }));
  if(!document.querySelector('[data-panel="reconciliation"]').hidden)void refreshRecon();
  if(!document.querySelector('[data-panel="history"]').hidden)void refreshHistory();
 }catch{if(id===requestId)$('detailStatus').textContent='Wallet not observed or local API unavailable.'}
}
for(const btn of document.querySelectorAll('[data-tab]'))btn.addEventListener('click',()=>{
 for(const b of document.querySelectorAll('[data-tab]'))b.classList.toggle('active',b===btn);
 for(const p of document.querySelectorAll('[data-panel]'))p.hidden=p.dataset.panel!==btn.dataset.tab;
 if(btn.dataset.tab==='reconciliation')void refreshRecon();
 if(btn.dataset.tab==='history')void refreshHistory();
});
$('watchWallet').addEventListener('click',async()=>{
 const address=selected;if(!address||watchBusy)return;const enable=!watching.has(address);
 watchBusy=true;watchRevision++;watchLabel();
 try{await post('/api/mi/wallet-watch',{wallet:address,watching:enable});if(enable)watching.add(address);else watching.delete(address)}
 catch{if(selected===address)$('detailStatus').textContent='Watch preference failed.'}
 finally{watchBusy=false;watchRevision++;watchLabel();void refresh()}
});
$('focusWallet').addEventListener('click',()=>{const wallet=research?.history?.recovery?.focus?.wallet;if(wallet){void inspect(wallet);document.querySelector('[data-tab="history"]').click()}});
$('refreshHistory').addEventListener('click',()=>void refreshHistory());
$('trackHistory').addEventListener('click',async()=>{const address=selected;if(!address||historyBusy)return;historyBusy=true;$('trackHistory').disabled=true;try{await post('/api/mi/wallet-history-track',{wallet:address,enabled:!historyTracking})}catch{if(selected===address)$('historyStatus').textContent='Tracking preference failed.'}finally{historyBusy=false;if(selected===address)void refreshHistory();void refresh()}});
$('refreshRecon').addEventListener('click',()=>void refreshRecon());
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
void refresh();setInterval(()=>{void refresh();if(selected&&document.visibilityState==='visible'&&!document.querySelector('[data-panel="reconciliation"]').hidden&& !$('refreshRecon').disabled)void refreshRecon();if(selected&&document.visibilityState==='visible'&&!document.querySelector('[data-panel="history"]').hidden&&!$('refreshHistory').disabled&&!historyBusy)void refreshHistory()},5000);
