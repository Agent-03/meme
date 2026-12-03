// Category 5 integration: separate evidence lanes, descriptive performance,
// immutable membership, no claim of full-history net profit or strategy edge.
import assert from 'node:assert/strict';
const FULL='FULL_KNOWN_ACCOUNT_FIFO';
const id=(w,s,slot)=>JSON.stringify([w,s,slot]);
const saleId=o=>JSON.stringify([o.signature,o.slot,o.transactionIndex,o.account,o.mint,o.quantityRaw]);
const sum=(rows,fn)=>rows.reduce((n,r)=>n+fn(r),0n);
const signed=x=>typeof x==='string'&&/^-?\d+$/.test(x);
const natural=x=>signed(x)&&BigInt(x)>=0n;
const count=(rows,fn)=>rows.filter(fn).length;
const ratio=(a,b)=>b?Math.round(a/b*1000000)/1000000:null;
function sales(outcomes){
 const seen=new Set(),matched=[];
 for(const o of outcomes??[]){const k=saleId(o);assert(!seen.has(k),'duplicate inventory sale');seen.add(k);
  if(o.classification!==FULL)continue;
  assert([o.quantityRaw,o.knownBasisQuantityRaw,o.unknownBasisQuantityRaw,o.knownConsumedCostLamports,o.proceedsLamports].every(natural)&&signed(o.conditionalPnlLamports)&&o.quantityRaw===o.knownBasisQuantityRaw&&o.unknownBasisQuantityRaw==='0'&&BigInt(o.proceedsLamports)-BigInt(o.knownConsumedCostLamports)===BigInt(o.conditionalPnlLamports),'invalid matched sale');
  assert(Array.isArray(o.sourceLots)&&o.sourceLots.length>0&&o.sourceLots.every(l=>natural(l.quantityRaw)&&natural(l.costLamports))&&sum(o.sourceLots,l=>BigInt(l.quantityRaw))===BigInt(o.quantityRaw)&&sum(o.sourceLots,l=>BigInt(l.costLamports))===BigInt(o.knownConsumedCostLamports),'invalid source lots');
  matched.push(o)
 }
 return {all:outcomes??[],matched};
}
function pnl(rows){return rows.length?sum(rows,x=>BigInt(x.conditionalPnlLamports)).toString():null}
function metrics(s){return {sales:s.all.length,matched:s.matched.length,unknownOrMixed:s.all.length-s.matched.length,matchedFraction:ratio(s.matched.length,s.all.length),positive:count(s.matched,o=>BigInt(o.conditionalPnlLamports)>0n),negative:count(s.matched,o=>BigInt(o.conditionalPnlLamports)<0n),conditionalPnlLamports:pnl(s.matched)}}
function fee(rows){
 const payers=rows.filter(r=>r.payer),failed=payers.filter(r=>r.failed);
 assert(payers.every(r=>r.signed&&natural(r.fee)),'payer fee evidence unavailable');
 return {payerTransactions:payers.length,failedPayerTransactions:failed.length,failedFeeLamports:sum(failed,r=>BigInt(r.fee)).toString(),successfulFeeLamports:sum(payers.filter(r=>!r.failed),r=>BigInt(r.fee)).toString()}
}
function activityStats(a){return {transactions:a.length,success:count(a,r=>!r.failed),failed:count(a,r=>r.failed),signed:count(a,r=>r.signed),feePayer:count(a,r=>r.payer),activeSlots:new Set(a.map(r=>r.slot)).size,...fee(a)}}
function after(p,f){return p===null?null:(BigInt(p)-BigInt(f)).toString()}
export function category5Completion(base,complex,full,state,activity){
 const {lower,upper}=base.slotWindow,width=upper-lower+1;assert(Number.isSafeInteger(width)&&width>=4,'invalid analysis window');
 const bounds=Array.from({length:4},(_,i)=>({lower:lower+Math.floor(i*width/4),upper:lower+Math.floor((i+1)*width/4)-1}));
 const wallets=new Set(base.wallets.map(w=>w.wallet)),keys=new Set(),payers=new Set(),ledger=new Map(),roles=new Map(),eventUnion=new Map(),eventConflicts=[],cycleUnion=new Map(),cycleConflicts=[],intermediary=new Set();
 assert(wallets.size===base.wallets.length&&activity.size===wallets.size,'wallet cohort changed');
 for(const [w,rows] of activity){assert(wallets.has(w),'unknown activity wallet');for(const r of rows){const k=id(w,r.signature,r.slot);assert(!keys.has(k)&&r.slot>=lower&&r.slot<=upper,'duplicate or outside activity');keys.add(k);if(r.payer){assert(!payers.has(r.signature),'duplicated fee payer');payers.add(r.signature)}}}
 for(const r of complex){const k=id(r.wallet,r.signature,r.slot);assert(keys.has(k)&&!ledger.has(k),'invalid complex membership');ledger.set(k,r);if(r.route)intermediary.add(k)}
 const fullKeys=new Set(),stateKeys=new Set();
 for(const [source,rows,seen] of [['FULL',full,fullKeys],['STATE',state,stateKeys]]){
  for(const r of rows){const k=id(r.wallet,r.signature,r.slot),c=ledger.get(k);assert(c&&!seen.has(k),'invalid diagnostic identity');seen.add(k);
   const ev=source==='FULL'?r.events?.records??[]:r.events??[];
   for(const e of ev.filter(e=>e.user===r.wallet&&e.status===(source==='FULL'?'EXACT_PARTICIPANT_LEG':'EXACT_LIFECYCLE_EVENT_LEG'))){
    assert(e.canonicalEventKeys.length===1&&natural(e.venueQuoteRaw),'invalid event proof');
    const ek=e.canonicalEventKeys[0],o=c.canonical.find(x=>x.eventKey===ek);assert(o&&o.program===e.program&&o.side===e.side,'event identity mismatch');
    const k2=JSON.stringify([k,ek]),prior=eventUnion.get(k2),row={wallet:r.wallet,signature:r.signature,slot:r.slot,eventKey:ek,program:e.program,side:e.side,venueQuoteRaw:e.venueQuoteRaw,sources:[source]};
    if(prior){if(prior.venueQuoteRaw!==row.venueQuoteRaw)eventConflicts.push({previous:prior,current:row});else prior.sources.push(source)}else eventUnion.set(k2,row);
   }
   if(r.intermediary?.status===(source==='FULL'?'RECONCILED_FLAT_INTERMEDIARY_ACTIVITY':'STATE_RECONCILED_FLAT_INTERMEDIARY'))intermediary.add(k);
   if(r.cycle?.status===(source==='FULL'?'EXACT_OBSERVED_SOL_CYCLE':'EXACT_STATE_SOL_CYCLE')){
    assert(signed(r.cycle.transactionNetLamports)&&r.cycle.positive===(BigInt(r.cycle.transactionNetLamports)>0n),'invalid cycle proof');
    const row={wallet:r.wallet,signature:r.signature,slot:r.slot,transactionNetLamports:r.cycle.transactionNetLamports,sources:[source]},old=cycleUnion.get(k);
    if(old){if(old.transactionNetLamports!==row.transactionNetLamports)cycleConflicts.push({previous:old,current:row});else old.sources.push(source)}else cycleUnion.set(k,row);
   }
  }
 }
 assert(fullKeys.size===ledger.size&&stateKeys.size===ledger.size,'incomplete complex evidence');
 const invalidEvents=new Set(eventConflicts.map(x=>JSON.stringify([id(x.previous.wallet,x.previous.signature,x.previous.slot),x.previous.eventKey]))),invalidCycles=new Set(cycleConflicts.map(x=>id(x.previous.wallet,x.previous.signature,x.previous.slot)));
 const goodEvents=[...eventUnion].filter(([k])=>!invalidEvents.has(k)).map(([,r])=>r),goodCycles=[...cycleUnion].filter(([k])=>!invalidCycles.has(k)).map(([,r])=>r);
 const eventByTx=new Map();for(const e of goodEvents){const k=id(e.wallet,e.signature,e.slot),set=eventByTx.get(k)??new Set();set.add(e.eventKey);eventByTx.set(k,set)}
 const unresolved=[...ledger].filter(([k,c])=>!c.canonical.every(o=>eventByTx.get(k)?.has(o.eventKey))).map(([,c])=>({wallet:c.wallet,signature:c.signature,slot:c.slot,category:c.category,providerReceipt:c.providerReceipt}));
 const results=[];
 for(const w of base.wallets){
  const a=activity.get(w.wallet);assert(a&&a.length===w.providerTransactions,'wallet activity count mismatch');
  assert(w.inventoryReplay&&w.externalPaymentSensitivity,'inventory scenario unavailable');
  const strict=sales(w.inventoryReplay.outcomes),inc=sales(w.externalPaymentSensitivity.includingPayments.outcomes),exc=sales(w.externalPaymentSensitivity.excludingPayments.outcomes);
  assert(w.externalPaymentSensitivity.identicalSaleMembership===true&&JSON.stringify(inc.all.map(saleId))===JSON.stringify(exc.all.map(saleId))&&JSON.stringify(inc.matched.map(saleId))===JSON.stringify(exc.matched.map(saleId)),'payment scenario membership changed');
  for(const x of [strict,inc,exc])for(const o of x.all)assert(o.slot>=lower&&o.slot<=upper&&keys.has(id(w.wallet,o.signature,o.slot)),'sale outside verified history');
  const st=metrics(strict),si=metrics(inc),se=metrics(exc),act=activityStats(a),cycles=goodCycles.filter(r=>r.wallet===w.wallet),routes=[...intermediary].filter(k=>ledger.get(k).wallet===w.wallet);
  const used=new Set([...strict.matched,...inc.matched,...exc.matched].flatMap(o=>[o.signature,...o.sourceLots.map(l=>l.signature)]));
  const overlaps=cycles.filter(r=>used.has(r.signature)).map(r=>r.signature);
  const labels=[];
  if(routes.length)labels.push('OBSERVED_INTERMEDIARY_ACTIVITY');
  if(cycles.length)labels.push('OBSERVED_CLOSED_CYCLE_ACTIVITY');
  if(strict.matched.length)labels.push('OBSERVED_MATCHED_INVENTORY_SALES');
  if(act.payerTransactions>=10&&act.activeSlots>=3)labels.push('REPEATED_SIGNED_PAYER_ACTIVITY');
  if(!labels.length)labels.push('INSUFFICIENT_ROLE_EVIDENCE');
  const blocks=bounds.map(b=>{
   const aa=a.filter(r=>r.slot>=b.lower&&r.slot<=b.upper),filter=x=>({all:x.all.filter(o=>o.slot>=b.lower&&o.slot<=b.upper),matched:x.matched.filter(o=>o.slot>=b.lower&&o.slot<=b.upper)}),ss=metrics(filter(strict)),ii=metrics(filter(inc)),ee=metrics(filter(exc)),ff=fee(aa),cc=cycles.filter(r=>r.slot>=b.lower&&r.slot<=b.upper);
   return {...b,activity:activityStats(aa),strict:ss,includingPayments:ii,excludingPayments:ee,strictAfterObservedBlockFailedFeesLamports:after(ss.conditionalPnlLamports,ff.failedFeeLamports),cycles:cc.length,cycleNetLamports:sum(cc,r=>BigInt(r.transactionNetLamports)).toString()}
  });
  results.push({wallet:w.wallet,labels,activity:act,strict:st,includingPayments:si,excludingPayments:se,strictAfterWindowFailedFeesLamports:after(st.conditionalPnlLamports,act.failedFeeLamports),includingAfterWindowFailedFeesLamports:after(si.conditionalPnlLamports,act.failedFeeLamports),cycles:cycles.length,cycleNetLamports:sum(cycles,r=>BigInt(r.transactionNetLamports)).toString(),intermediaryRecords:routes.length,cycleInventorySignatureOverlaps:overlaps,blocks,systematicTraderVerified:false,performanceConsistencyVerified:false,netProfitVerified:false});
 }
 const aggregate=k=>{const ws=results.filter(w=>w[k].matched>0),v=ws.map(w=>BigInt(w[k].conditionalPnlLamports)),total=sum(ws,w=>BigInt(w[k].conditionalPnlLamports)),positive=v.filter(x=>x>0n).reduce((a,b)=>a+b,0n),largest=ws.reduce((a,b)=>!a||BigInt(b[k].conditionalPnlLamports)>BigInt(a[k].conditionalPnlLamports)?b:a,null);return {sales:sum(results,w=>BigInt(w[k].sales)).toString(),matched:sum(results,w=>BigInt(w[k].matched)).toString(),wallets:ws.length,conditionalPnlLamports:ws.length?total.toString():null,positiveWallets:count(ws,w=>BigInt(w[k].conditionalPnlLamports)>0n),negativeWallets:count(ws,w=>BigInt(w[k].conditionalPnlLamports)<0n),largestWallet:largest?.wallet??null,largestSharePositivePnl:largest&&positive>0n?Number(BigInt(largest[k].conditionalPnlLamports)*1000000n/positive)/1000000:null,withoutLargestLamports:largest?(total-BigInt(largest[k].conditionalPnlLamports)).toString():null,afterMatchedWalletFailedFeesLamports:ws.length?(total-sum(ws,w=>BigInt(w.activity.failedFeeLamports))).toString():null}};
 return {version:'CATEGORY5-COMPLETION-READINESS-1',scope:'FIXED_HISTORICAL_WINDOW_NOT_COMPLETE_WALLET_ECONOMICS',slotWindow:base.slotWindow,selectedWallets:results.length,activeWallets:count(results,w=>w.activity.transactions>0),profitability:{strict:aggregate('strict'),includingPayments:aggregate('includingPayments'),excludingPayments:aggregate('excludingPayments'),allWindowPayerFees:fee([...activity.values()].flat()),inventoryAndCyclePnlCombined:false},complex:{participantRecords:ledger.size,unionCanonicalEventLegs:goodEvents.length,fullyAttributedParticipantRecords:ledger.size-unresolved.length,eventConflicts,cycleConflicts,intermediaryRecords:intermediary.size,exactCycleRecords:goodCycles.length,cycleNetLamports:sum(goodCycles,r=>BigInt(r.transactionNetLamports)).toString(),cycleInventoryOverlapRecords:results.reduce((n,w)=>n+w.cycleInventorySignatureOverlaps.length,0),unresolved,events:goodEvents,cycles:goodCycles},wallets:results,acceptance:{frozenHistoricalEvidence:true,profitabilityReconstructionComplete:false,systematicTraderIdentificationComplete:false,complexAccountingComplete:false,performanceConsistencyComplete:false,forwardValidationComplete:false,category5Green:false},limitations:['Labels are overlapping descriptive activity, not permanent entity or bot identity. Ten signed payer observations across three slots is a diagnostic threshold, not statistical proof.','Four chronological blocks within one selected historical window are not independent samples. Sale-time blocks may include acquisition cost from earlier blocks.','Failed fee deductions are sensitivity measures only; successful fees already embedded in inventory and cycle cash are never deducted again. Inventory, external-payment scenarios, cycle net and routed volume remain separate; no wallet-wide profit sum.','V15 fixed-window inventory does not incorporate prior targeted backfill results unless exact ancestry and source lot membership are revalidated. Forward evidence is a separate gate.'],inventoryVerified:false,netProfitVerified:false,statisticalEdgeVerified:false,category5Green:false,auditRpcRequests:0};
}

 // Reuse only the independently replayed V15 basis report. Keep every
 // original strict sale and its original transaction membership intact.
export function applyReplayedBasis(base,basis){
 assert.equal(basis.version,'CATEGORY5-V15-BASIS-INTEGRATION-1');
 const rows=new Map();
 const key=(w,o)=>JSON.stringify([w,saleId(o),o.proceedsLamports]);
 for(const r of basis.rows){const k=key(r.wallet,r.original);assert(!rows.has(k),'duplicate basis row');rows.set(k,r)}
 let recovered=0,matched=0,total=0n;
 const wallets=base.wallets.map(w=>({...w,inventoryReplay:{...w.inventoryReplay,outcomes:w.inventoryReplay.outcomes.map(o=>{
  const k=key(w.wallet,o),r=rows.get(k);assert(r,'missing basis row');rows.delete(k);
  assert.deepEqual(r.original,o);assert.equal(key(w.wallet,r.strict),k,'basis identity changed');
  if(r.source==='V15')assert.deepEqual(r.strict,o);
  else {assert.equal(r.source,'V15_WIDER_ACCOUNT_REPLAY');assert(o.classification!==FULL&&r.strict.classification===FULL,'invalid recovery');recovered++}
  if(r.strict.classification===FULL){sales([r.strict]);matched++;total+=BigInt(r.strict.conditionalPnlLamports)}
  return r.strict;
 })}}));
 assert.equal(rows.size,0,'unexpected basis rows');assert.equal(recovered,basis.recovered);assert.equal(matched,basis.matched);assert.equal(matched?total.toString():null,basis.conditionalMatchedPnlLamports);
 return {...base,wallets};
}
