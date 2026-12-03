// Descriptive, fixed-window wallet behavior. No independence or edge inference.
import assert from 'node:assert/strict';
const FULL='FULL_KNOWN_ACCOUNT_FIFO';
const sum=(rows)=>rows.reduce((n,r)=>n+BigInt(r.strict.conditionalPnlLamports),0n);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const key=(w,o)=>JSON.stringify([w,o.signature,o.slot,o.transactionIndex,o.account,o.mint,o.quantityRaw,o.proceedsLamports]);
const ratio=(n,d)=>d?Math.round(n/d*1e6)/1e6:null;
function stats(rows){
 const m=rows.filter(r=>r.strict.classification===FULL),v=m.map(r=>BigInt(r.strict.conditionalPnlLamports));
 const ages=m.map(r=>r.strict.holdingSeconds).filter(safe).sort((a,b)=>a-b);
 return {originalSales:rows.length,matchedSales:m.length,matchedFraction:ratio(m.length,rows.length),distinctMatchedMints:new Set(m.map(r=>r.strict.mint)).size,positiveSales:v.filter(x=>x>0n).length,negativeSales:v.filter(x=>x<0n).length,flatSales:v.filter(x=>x===0n).length,conditionalPnlLamports:m.length?sum(m).toString():null,holdingAgeObservations:ages.length,medianLotAgeSeconds:ages.length?(ages[(ages.length-1)>>1]+ages[ages.length>>1])/2:null,lotAgeBuckets:{under10s:ages.filter(x=>x<10).length,from10sToUnder60s:ages.filter(x=>x>=10&&x<60).length,from60sToUnder1h:ages.filter(x=>x>=60&&x<3600).length,from1h:ages.filter(x=>x>=3600).length}};
}
// Fees are charged to the explicit fee payer, not all transaction participants.
// Failed fees have no matched acquisition lot and are reported separately.
export function feeEconomics(activity,matchedRows){
 const payers=activity.filter(x=>x.feePayer===true),failed=payers.filter(x=>x.failed===true),successful=payers.filter(x=>x.failed===false);
 const known=x=>x.feePayerSigner===true&&typeof x.networkFeeLamports==='string'&&/^\d+$/.test(x.networkFeeLamports)&&BigInt(x.networkFeeLamports)<=BigInt(Number.MAX_SAFE_INTEGER);
 const total=rows=>rows.filter(known).reduce((n,x)=>n+BigInt(x.networkFeeLamports),0n);
 const missing=failed.filter(x=>!known(x)).length,shapes=new Map();
 for(const x of failed){
  const shape=x.failureShape??{outerInstructionIndex:null,outerProgram:null,error:'UNAVAILABLE'},k=JSON.stringify(shape),g=shapes.get(k)??{...shape,transactions:0,observedFeesLamports:0n,unknownFeeRecords:0,examples:[]};
  g.transactions++;
  if(known(x))g.observedFeesLamports+=BigInt(x.networkFeeLamports);else g.unknownFeeRecords++;
  if(g.examples.length<2)g.examples.push({signature:x.signature,slot:x.slot,providerReceipt:x.providerReceipt??null});
  shapes.set(k,g);
 }
 return {feePayerTransactions:payers.length,failedFeePayerTransactions:failed.length,successfulFeePayerTransactions:successful.length,unknownFeePayerRecords:payers.filter(x=>!known(x)).length,unknownFailedFeeRecords:missing,observedFailedFeesLamports:total(failed).toString(),observedSuccessfulFeesLamports:total(successful).toString(),observedTotalFeesLamports:total(payers).toString(),matchedAfterAllObservedWindowFailedFeesLamports:matchedRows.length&&missing===0?(sum(matchedRows)-total(failed)).toString():null,failureShapes:[...shapes.values()].sort((a,b)=>b.transactions-a.transactions).map(g=>({...g,observedFeesLamports:g.observedFeesLamports.toString()})),scope:'OBSERVED_FEE_PAYER_COSTS_FIXED_WINDOW_NOT_WALLET_NET_PROFIT'};
}
export function behaviorResearch(consolidated,base,activity){
 const {lower,upper}=consolidated.base.slotWindow,width=upper-lower+1;
 assert(safe(lower)&&safe(upper)&&width>=4,'invalid fixed window');
 const rows=consolidated.rows,known=new Set();
 for(const r of rows){const k=key(r.wallet,r.original);assert(!known.has(k)&&r.original.slot>=lower&&r.original.slot<=upper&&k===key(r.wallet,r.strict),'invalid consolidated identity');known.add(k)}
 const bounds=Array.from({length:4},(_,i)=>({lower:lower+Math.floor(i*width/4),upper:lower+Math.floor((i+1)*width/4)-1}));
 const matched=rows.filter(r=>r.strict.classification===FULL),total=sum(matched);
 const walletRows=base.wallets.map(w=>{
  const r=rows.filter(x=>x.wallet===w.wallet),a=activity.get(w.wallet)??[];
  assert.equal(a.length,w.providerTransactions,'provider activity count mismatch');
  const distinct=new Set(a.map(x=>x.signature));assert.equal(distinct.size,a.length,'duplicate address activity');
  const baselineIncluding=new Map((w.externalPaymentSensitivity?.includingPayments?.outcomes??[]).map(o=>[key(w.wallet,o),o]));
  const baselineExcluding=new Map((w.externalPaymentSensitivity?.excludingPayments?.outcomes??[]).map(o=>[JSON.stringify([o.signature,o.slot,o.transactionIndex,o.account,o.mint,o.quantityRaw]),o]));
  const baselineMatches=r.filter(x=>{
   const o=baselineIncluding.get(key(w.wallet,x.original)),q=x.original;
   const e=baselineExcluding.get(JSON.stringify([q.signature,q.slot,q.transactionIndex,q.account,q.mint,q.quantityRaw]));
   return x.strict.classification!==FULL&&o?.classification===FULL&&e?.classification===FULL;
  });
  const anyScenario=r.filter(x=>x.strict.classification!==FULL&&(x.paymentScenario||baselineMatches.includes(x)));
  const times=a.map(x=>x.blockTime).filter(safe).sort((a,b)=>a-b);
  const m=r.filter(x=>x.strict.classification===FULL);
  return {wallet:w.wallet,participantRole:w.participantRole,feeEconomics:feeEconomics(a,m),failureFraction:ratio(a.filter(x=>x.failed).length,a.length),providerTransactions:a.length,successfulTransactions:a.filter(x=>!x.failed).length,failedTransactions:a.filter(x=>x.failed).length,signerTransactions:a.filter(x=>x.signer).length,feePayerTransactions:a.filter(x=>x.feePayer).length,activeSlots:new Set(a.map(x=>x.slot)).size,knownCanonicalParticipants:w.matchedCanonical,providerTransactionsPer1000Slots:ratio(a.length*1000,width),observedBlockTimeCount:times.length,observedActivitySpanSeconds:times.length?times.at(-1)-times[0]:null,...stats(r),originalStrictUnmatchedWithBaselineScenario:baselineMatches.length,originalStrictUnmatchedWithAnyRetainedScenario:anyScenario.length,originalStrictUnmatchedWithoutRetainedScenario:r.length-m.length-anyScenario.length,leaveWalletOutMatchedSales:matched.length-m.length,leaveWalletOutConditionalPnlLamports:matched.length>m.length?(total-sum(m)).toString():null,blocks:bounds.map(b=>({...b,providerTransactions:a.filter(x=>x.slot>=b.lower&&x.slot<=b.upper).length,...stats(r.filter(x=>x.original.slot>=b.lower&&x.original.slot<=b.upper))})),systematicTraderVerified:false,performanceConsistencyVerified:false};
 });
 assert.equal(walletRows.reduce((n,w)=>n+w.originalSales,0),rows.length,'wallet membership mismatch');
 const withMatches=walletRows.filter(w=>w.matchedSales>0),walletPnl=withMatches.map(w=>BigInt(w.conditionalPnlLamports));
 const positive=walletPnl.filter(x=>x>0n),negative=walletPnl.filter(x=>x<0n);
 const grossPositive=positive.reduce((a,b)=>a+b,0n),grossNegative=negative.reduce((a,b)=>a+b,0n);
 const largest=withMatches.reduce((a,b)=>!a||BigInt(b.conditionalPnlLamports)>BigInt(a.conditionalPnlLamports)?b:a,null);
 const allPayers=[...activity.values()].flat().filter(x=>x.feePayer===true);
 assert.equal(new Set(allPayers.map(x=>x.signature)).size,allPayers.length,'fee payer transaction duplicated across cohort');
 const aggregateFees=feeEconomics(allPayers,matched);
 const matchedWalletFees=withMatches.reduce((n,w)=>n+BigInt(w.feeEconomics.observedFailedFeesLamports),0n);
 const missingMatched=withMatches.reduce((n,w)=>n+w.feeEconomics.unknownFailedFeeRecords,0);
 const feeSummary={...aggregateFees,matchedWalletObservedFailedFeesLamports:matchedWalletFees.toString(),matchedAfterMatchedWalletWindowFailedFeesLamports:matched.length&&missingMatched===0?(total-matchedWalletFees).toString():null,matchedWalletUnknownFailedFeeRecords:missingMatched,unmatchedWalletObservedFailedFeesLamports:(BigInt(aggregateFees.observedFailedFeesLamports)-matchedWalletFees).toString()};
 const grossPositiveShare=largest&&grossPositive>0n?Number(BigInt(largest.conditionalPnlLamports)*1000000n/grossPositive)/1000000:null;
 return {version:'CATEGORY5-FIXED-WINDOW-BEHAVIOR-2',feeEconomics:feeSummary,scope:'DESCRIPTIVE_FROZEN_COHORT_NOT_TRADER_CLASSIFICATION_OR_EDGE',slotWindow:{lower,upper},selectedWallets:walletRows.length,activeWallets:walletRows.filter(w=>w.providerTransactions>0).length,walletsWithMatchedSales:withMatches.length,...stats(rows),originalStrictUnmatchedWithBaselineScenario:walletRows.reduce((n,w)=>n+w.originalStrictUnmatchedWithBaselineScenario,0),originalStrictUnmatchedWithAnyRetainedScenario:walletRows.reduce((n,w)=>n+w.originalStrictUnmatchedWithAnyRetainedScenario,0),originalStrictUnmatchedWithoutRetainedScenario:walletRows.reduce((n,w)=>n+w.originalStrictUnmatchedWithoutRetainedScenario,0),concentration:{positiveWallets:positive.length,negativeWallets:negative.length,flatWallets:walletPnl.filter(x=>x===0n).length,grossPositiveWalletPnlLamports:grossPositive.toString(),grossNegativeWalletPnlLamports:grossNegative.toString(),largestConditionalPnlWallet:largest?.wallet??null,largestShareOfPositiveWalletPnl:grossPositiveShare,withoutLargestWalletConditionalPnlLamports:largest?.leaveWalletOutConditionalPnlLamports??null},blocks:bounds.map(b=>({...b,...stats(rows.filter(x=>x.original.slot>=b.lower&&x.original.slot<=b.upper))})),wallets:walletRows,systematicTraderVerified:false,performanceConsistencyVerified:false,statisticalEdgeVerified:false,netProfitVerified:false,category5Green:false,auditRpcRequests:0,limitations:['Four contiguous slot blocks of a single frozen window, not independent validation periods. Address activity includes nontrades, failed transactions and non-signers; no inferred trading rate or bot identity.','Matched sale statistics are conditional on available basis and qualification, not wallet returns. Leave-one-wallet-out is descriptive concentration sensitivity only.','Successful transaction fees are shown separately and never deducted again from matched cash flows. Failed fee sensitivities subtract observed payer fees in the frozen window only, including fees from attempts unrelated to matched sales. Not wallet net profit or a full economic cost bound. Error index identifies the outer instruction, not necessarily the underlying failing CPI.','Baseline and backfill payment scenarios checked for original sale identity, not summed or substituted into strict results. Unknown here means no retained matched scenario on this original strict sale, not a claim about every wallet sale.']};
}
