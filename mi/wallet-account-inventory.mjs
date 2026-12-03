// Conditional account-scoped FIFO. Separate from the legacy strict wallet ledger.
// No assumption of complete wallet-owned account coverage or lifetime cost basis.
import {orderedHistory} from './wallet-history-accounting.mjs';
const SOL='So11111111111111111111111111111111111111112';
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const sum=lots=>lots.reduce((n,l)=>n+l.q,0n);
const require=(ok,msg)=>{if(!ok)throw Error(msg)};
export const INVENTORY_VERSION='CATEGORY5-ACCOUNT-FIFO-1';
export function replayAccountInventory(records){
 const states=new Map(),outcomes=[],reasons={};let matched=0,mixed=0,unknown=0,buys=0,resetCount=0,partial=0,ambiguous=0,unsupported=0,opening=0,continuity=0,net=0n,costSum=0n,proceedsSum=0n,thirdPartySum=0n;
 const count=k=>{reasons[k]=(reasons[k]??0)+1};
 const unknownLots=q=>q?[{q,cash:null,fee:null,time:null,signature:null}]:[];
 function replace(s,q,why){s.lots=unknownLots(q);resetCount++;count(why)}
 function consume(s,q){
  let left=q,known=0n,unknownQ=0n,cost=0n,fee=0n,age=0n,ageKnown=true;
  const sources=[];
  while(left>0n){
   const l=s.lots[0];require(l&&l.q>0n,'FIFO quantity underflow');
   const take=left<l.q?left:l.q;
   if(l.cash===null){unknownQ+=take;ageKnown=false}
   else{const c=l.cash*take/l.q,f=l.fee*take/l.q;known+=take;cost+=c;fee+=f;l.cash-=c;l.fee-=f;sources.push({signature:l.signature,quantityRaw:take.toString(),costLamports:c.toString()});if(safe(l.time)&&safe(s.time)&&s.time>=l.time)age+=take*BigInt(s.time-l.time);else ageKnown=false}
   l.q-=take;left-=take;if(l.q===0n)s.lots.shift();
  }
  return {known,unknownQ,cost,fee,age,ageKnown,sources};
 }
 for(const {record:r,ordered} of orderedHistory(records)){
  if(r.status==='FAILED_TRANSACTION')continue;
  if(!r.balance||r.balance.tokenEvidencePartial||!Array.isArray(r.balance.tokenDeltas)){
   partial++;count('GLOBAL_EVIDENCE_BARRIER');states.clear();continue;
  }
  if(!ordered){ambiguous++;count('AMBIGUOUS_ORDER_BARRIER');states.clear();continue}
  const deltas=r.balance.tokenDeltas.filter(t=>t.mint!==SOL),addressSet=new Set();
  // Validate entire transaction before mutating any state.
  for(const t of deltas){
   require(typeof t.mint==='string'&&Array.isArray(t.accounts)&&t.accounts.length>0,'invalid mint account evidence');
   let delta=0n;
   for(const a of t.accounts){require(typeof a.address==='string'&&!addressSet.has(a.address)&&raw(a.preRaw)&&raw(a.postRaw),'invalid/duplicate owned account balance');addressSet.add(a.address);delta+=BigInt(a.postRaw)-BigInt(a.preRaw)}
   require(delta.toString()===t.delta,'token delta conservation failure');
  }
  const tr=r.trade,tradeStatus=['SINGLE_SWAP_CASH_FLOW_CANDIDATE','MEDIATED_SWAP_CASH_FLOW_CANDIDATE'].includes(r.status);
  for(const t of deltas){
   const changed=t.accounts.filter(a=>a.preRaw!==a.postRaw);
   const eligible=tradeStatus&&tr?.mint===t.mint&&changed.length===1&&raw(tr.baseRaw)&&BigInt(tr.baseRaw)>0n&&raw(tr.cashLamports)&&BigInt(tr.cashLamports)>0n&&raw(tr.thirdPartyNetworkFeeLamports??'0')&&['buy','sell'].includes(tr.side)&&BigInt(t.delta)===(tr.side==='buy'?1n:-1n)*BigInt(tr.baseRaw);
   if(tr?.mint===t.mint&&!eligible){unsupported++;count('UNQUALIFIED_OR_MULTI_ACCOUNT_SWAP')}
   for(const a of t.accounts){
    const pre=BigInt(a.preRaw),post=BigInt(a.postRaw),k=JSON.stringify([t.mint,a.address]);
    let s=states.get(k);
    // Account reuse under another mint invalidates prior account state.
    for(const [other,v] of states)if(v.address===a.address&&other!==k){states.delete(other);count('ACCOUNT_MINT_REUSE')}
    if(!s){s={mint:t.mint,address:a.address,lots:unknownLots(pre),time:r.blockTime};states.set(k,s);if(pre>0n){opening++;count('NONZERO_FIRST_OBSERVED_BALANCE')}}
    else if(sum(s.lots)!==pre){continuity++;replace(s,pre,'ACCOUNT_CONTINUITY_RESET')}
    s.time=r.blockTime;
    if(pre===post)continue;
    if(!eligible){replace(s,post,'UNCLASSIFIED_ACCOUNT_MOVEMENT');continue}
    const q=BigInt(tr.baseRaw),cash=BigInt(tr.cashLamports),fee=BigInt(tr.thirdPartyNetworkFeeLamports??'0');
    if(tr.side==='buy'){
     require(post-pre===q,'purchase conservation failure');
     s.lots.push({q,cash,fee,time:r.blockTime??null,signature:r.signature});buys++;
    }else{
     require(pre-post===q,'sale conservation failure');
     const x=consume(s,q),whole=x.unknownQ===0n;
     const classification=whole?'FULL_KNOWN_ACCOUNT_FIFO':x.known>0n?'MIXED_UNKNOWN_BASIS':'UNKNOWN_BASIS';
     if(whole){matched++;net+=cash-x.cost;costSum+=x.cost;proceedsSum+=cash;thirdPartySum+=x.fee+fee}
     else if(x.known>0n)mixed++;else unknown++;
     outcomes.push({signature:r.signature,slot:r.slot,transactionIndex:r.transactionIndex??null,mint:t.mint,account:a.address,classification,quantityRaw:q.toString(),knownBasisQuantityRaw:x.known.toString(),unknownBasisQuantityRaw:x.unknownQ.toString(),knownConsumedCostLamports:x.known>0n?x.cost.toString():null,proceedsLamports:cash.toString(),conditionalPnlLamports:whole?(cash-x.cost).toString():null,thirdPartyNetworkFeeSensitivityLamports:whole?(x.fee+fee).toString():null,holdingSeconds:whole&&x.ageKnown?Number(x.age/q):null,sourceLots:x.sources});
    }
    require(sum(s.lots)===post,'post balance conservation failure');
   }
  }
 }
 const positions=[...states.values()].map(s=>({mint:s.mint,account:s.address,observedRaw:sum(s.lots).toString(),knownBasisRaw:s.lots.filter(l=>l.cash!==null).reduce((n,l)=>n+l.q,0n).toString(),unknownBasisRaw:s.lots.filter(l=>l.cash===null).reduce((n,l)=>n+l.q,0n).toString()}));
 return {version:INVENTORY_VERSION,scope:'CONDITIONAL_OBSERVED_TOKEN_ACCOUNT_FIFO_NOT_WALLET_WIDE',qualifiedBuys:buys,fullyMatchedSales:matched,mixedBasisSales:mixed,unknownBasisSales:unknown,unsupportedSwapCandidates:unsupported,nonzeroOpeningAccounts:opening,continuityResets:continuity,inventoryResets:resetCount,partialEvidenceBarriers:partial,ambiguousOrderBarriers:ambiguous,conditionalMatchedPnlLamports:matched?net.toString():null,matchedCostLamports:matched?costSum.toString():null,matchedProceedsLamports:matched?proceedsSum.toString():null,matchedThirdPartyFeeSensitivityLamports:matched?thirdPartySum.toString():null,reasons,positions,outcomes,inventoryVerified:false,netProfitVerified:false,coverageComplete:false,note:'Account-local FIFO under observed address-history continuity; unobserved account activity may change results. Unknown opening lots consume first; mixed sales never contribute P&L. Unclassified balance changes invalidate affected account basis. No lifetime wallet net profit or wallet-wide tax FIFO.'};
}

// Separate research scenarios. Do not relabel the source evidence or strict
// inventory ledger. Payments are observed outflows, not verified tips.
export function externalPaymentEvidence(r){
 const t=r.trade,transfers=r.externalNativeTransfers;
 if(r.status!=='SWAP_WITH_EXTERNAL_TRANSFERS'||r.qualificationReason!=='EXPLICIT_EXTERNAL_TRANSFER'||t?.executionMode!=='DIRECT'||!['buy','sell'].includes(t.side)||!raw(t.cashLamports)||!raw(t.externalTransferLamports)||!raw(r.externalNativeTransferLamports)||!Array.isArray(transfers)||!transfers.length||!r.balance||r.balance.tokenEvidencePartial||!Array.isArray(r.balance.tokenDeltas))return null;
 const owned=new Set([r.wallet,...r.balance.tokenDeltas.flatMap(x=>x.accounts.map(a=>a.address))]);
 let total=0n;
 for(const x of transfers){
  if(typeof x.destination!=='string'||! /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.destination)||owned.has(x.destination)||!raw(x.lamports)||BigInt(x.lamports)<=0n)return null;
  total+=BigInt(x.lamports);
 }
 const cash=BigInt(t.cashLamports);
 if(total!==BigInt(t.externalTransferLamports)||total!==BigInt(r.externalNativeTransferLamports)||cash<=0n||r.walletAndTouchedTokenAccountsLamportDelta!==(t.side==='buy'?-cash:cash).toString())return null;
 const excluding=t.side==='buy'?cash-total:cash+total;
 if(excluding<=0n||!raw(excluding.toString()))return null;
 return {totalLamports:total.toString(),includingLamports:cash.toString(),excludingLamports:excluding.toString(),transfers};
}
export function replayExternalPaymentSensitivity(records){
 let admitted=0,rejected=0,total=0n;
 const including=[],excluding=[];
 for(const r of records){
  if(r.status!=='SWAP_WITH_EXTERNAL_TRANSFERS'){including.push(r);excluding.push(r);continue}
  const p=externalPaymentEvidence(r);
  if(!p){rejected++;including.push(r);excluding.push(r);continue}
  admitted++;total+=BigInt(p.totalLamports);
  // This local projection changes eligibility only in the two sensitivity runs.
  const scenario=cash=>({...r,status:'SINGLE_SWAP_CASH_FLOW_CANDIDATE',trade:{...r.trade,cashLamports:cash}});
  including.push(scenario(p.includingLamports));excluding.push(scenario(p.excludingLamports));
 }
 const a=replayAccountInventory(including),b=replayAccountInventory(excluding);
 const identity=x=>JSON.stringify(x.outcomes.map(o=>[o.signature,o.slot,o.account,o.mint,o.classification,o.quantityRaw,o.knownBasisQuantityRaw,o.sourceLots.map(l=>[l.signature,l.quantityRaw])]));
 require(identity(a)===identity(b),'external payment sensitivity sale membership mismatch');
 const difference=a.fullyMatchedSales?BigInt(b.conditionalMatchedPnlLamports)-BigInt(a.conditionalMatchedPnlLamports):null;
 require(difference===null||difference>=0n,'external payment sensitivity sign mismatch');
 return {version:'CATEGORY5-EXTERNAL-PAYMENT-SENSITIVITY-1',scope:'HYPOTHETICAL_ACCOUNT_LOCAL_CASH_FLOW_NOT_VERIFIED_SWAP_PROFIT',admittedPaymentRecords:admitted,rejectedPaymentRecords:rejected,observedAdmittedExternalLamports:total.toString(),includingPayments:a,excludingPayments:b,matchedPaymentSensitivityLamports:difference?.toString()??null,identicalSaleMembership:true,netProfitVerified:false,inventoryVerified:false,note:'Including scenario retains observed transaction cash including outward payments; excluding scenario removes those explicit outflows arithmetically. Neither establishes payment purpose, complete wallet profit, or a true profit bound. Strict replay remains separate.'};
}
