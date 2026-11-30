// DISC.3: historical evidence is separate from live signals and receipts.
import {decodeTransactionEvents} from './native-decoder.mjs';
import {reconcileTransaction} from './wallet-reconcile.mjs';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const SYSTEM='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const COMPUTE='ComputeBudget111111111111111111111111111111',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const signed=x=>typeof x==='string'&&/^-?\d+$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
export const HISTORY_VERSION='MI4C-HISTORY-1';
export function deriveHistoryEvidence(tx,{wallet,signature,slot,observed=[]}){
 const m=tx?.meta,msg=tx?.transaction?.message;
 if(!m||!msg||tx.slot!==slot||tx.transaction.signatures?.[0]!==signature)return null;
 const keys=msg.accountKeys?.map(k=>typeof k==='string'?k:k?.pubkey);
 if(!Array.isArray(keys)||!keys.includes(wallet)||keys.some(k=>!key(k)))return null;
 if(m.err!==null)return {version:HISTORY_VERSION,wallet,signature,slot,status:'FAILED_TRANSACTION',feeLamports:keys[0]===wallet&&safe(m.fee)?String(m.fee):null,blockTime:tx.blockTime??null};
 const r=reconcileTransaction(tx,{wallet,signature,slot});if(!r)return null;
 const decoded=decodeTransactionEvents(tx);
 const allTrades=decoded.events.filter(e=>(e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name)));
 const events=allTrades.filter(e=>e.fields.user===wallet);
 const changes=r.tokenDeltas.filter(x=>x.delta!=='0'&&x.mint!==SOL);
 // Include lamports in touched wallet-owned token accounts (including wrapped
 // SOL) so rent deposited/reclaimed internally is not double counted.
 let cash=null;
 if(signed(r.walletNativeLamportDelta)&&!r.tokenEvidencePartial){
  let n=BigInt(r.walletNativeLamportDelta),ok=true;const owned=new Set(r.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
  for(const address of owned){
   const i=keys.indexOf(address);
   if(i<0||!safe(m.preBalances[i])||!safe(m.postBalances[i])){ok=false;break}
   n+=BigInt(m.postBalances[i])-BigInt(m.preBalances[i]);
  }
  if(ok)cash=n.toString();
 }
 const out={version:HISTORY_VERSION,wallet,signature,slot,blockTime:tx.blockTime??null,status:'ACCOUNT_CHANGES_ONLY',balance:r,
  walletAndTouchedTokenAccountsLamportDelta:cash,eventCount:events.length,decoder:{rejected:decoded.rejected||0,truncated:!!decoded.truncated,failedInvocation:!!decoded.failedInvocation},trade:null};
 if(allTrades.length!==1||events.length!==1||changes.length!==1||cash===null||r.tokenEvidencePartial||decoded.rejected||decoded.truncated||decoded.failedInvocation)return out;
 const e=events[0],f=e.fields,change=changes[0],side=e.program==='pumpfun'?(f.is_buy?'buy':'sell'):e.name==='BuyEvent'?'buy':'sell';
 const base=e.program==='pumpfun'?f.token_amount:side==='buy'?f.base_amount_out:f.base_amount_in;
 const quote=e.program==='pumpfun'?f.quote_amount:side==='buy'?f.quote_amount_in:f.quote_amount_out;
 if(!raw(base)||!raw(quote)||BigInt(base)<=0n||BigInt(quote)<=0n||BigInt(change.delta)!==(side==='buy'?1n:-1n)*BigInt(base))return out;
 const compatible=observed.filter(x=>x.wallet===wallet&&x.signature===signature&&x.slot===slot&&x.mint===change.mint&&x.side===side&&x.baseRaw===base&&x.quoteRaw===quote&&x.program===e.program);
 const nativeSol=e.program==='pumpfun'&&f.mint===change.mint&&[SOL,ZERO].includes(f.quote_mint);
 const observedSol=compatible.length===1&&compatible[0].quoteSymbol==='SOL';
 const transientQuote=msg.instructions?.some(i=>i.programId===ATA&&['create','createIdempotent'].includes(i.parsed?.type)&&i.parsed.info?.wallet===wallet&&i.parsed.info?.mint===SOL&&i.parsed.info?.account===f.user_quote_token_account);
 const ammSol=e.program==='pumpswap'&&change.accounts.some(a=>a.address===f.user_base_token_account)&&(transientQuote||r.tokenDeltas.some(t=>t.mint===SOL&&t.accounts.some(a=>a.address===f.user_quote_token_account)));
 if(!nativeSol&&!observedSol&&!ammSol)return out;
 // Only direct single-swap outer transactions, optional compute budget and
 // associated token creation. Reject arbitrary routing/transfer instructions.
 const ix=msg.instructions;
 if(!Array.isArray(ix)||!msg.accountKeys.some(k=>k?.pubkey===wallet&&k.signer===true)||ix.filter(i=>[PUMP,AMM].includes(i.programId)).length!==1)return out;
 const owned=new Set(r.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
 const wrapped=new Set(r.tokenDeltas.filter(t=>t.mint===SOL).flatMap(t=>t.accounts.map(a=>a.address)));
 // A parsed associated-account create can establish transient wrapped SOL
 // ownership even if the account is closed before the transaction ends.
 for(const i of ix)if(i.programId===ATA&&['create','createIdempotent'].includes(i.parsed?.type)&&i.parsed.info?.wallet===wallet&&i.parsed.info?.mint===SOL&&key(i.parsed.info?.account)){owned.add(i.parsed.info.account);wrapped.add(i.parsed.info.account)}
 let external=0n;const externalTransfers=[];
 for(const i of ix){
  if([PUMP,AMM,COMPUTE].includes(i.programId))continue;
  const p=i.parsed,info=p?.info;
  if(i.programId===ATA&&['create','createIdempotent'].includes(p?.type)&&info?.wallet===wallet&&info?.source===wallet&&key(info?.account))continue;
  if(i.programId===SYSTEM&&p?.type==='transfer'&&info?.source===wallet&&key(info.destination)&&safe(info.lamports)){
   if(!owned.has(info.destination)){external+=BigInt(info.lamports);externalTransfers.push({destination:info.destination,lamports:String(info.lamports)})}
   continue;
  }
  if([TOKEN,TOKEN22].includes(i.programId)&&p?.type==='syncNative'&&wrapped.has(info?.account))continue;
  if([TOKEN,TOKEN22].includes(i.programId)&&p?.type==='closeAccount'&&wrapped.has(info?.account)&&info?.destination===wallet&&info?.owner===wallet)continue;
  return out;
 }
 // Extra native transfers are explicit wallet cash movements, not proven
 // tips/fees. Keep them visible; exclude them from strict swap FIFO.
 out.externalNativeTransfers=externalTransfers;out.externalNativeTransferLamports=external.toString();
 
 if(side==='buy'&&BigInt(cash)>=0n||side==='sell'&&BigInt(cash)<=0n)return out;
 const fee=r.feePayer?r.networkFeeLamports:'0';if(!raw(fee))return out;
 const feeFields={};
 for(const k of ['fee','creator_fee','lp_fee','protocol_fee','coin_creator_fee','cashback','buyback_fee','user_quote_amount_in','user_quote_amount_out'])if(raw(f[k]))feeFields[k]=f[k];
 // Exact transaction-wide observed cash changes, not independent proof of
 // all instruction-level costs or complete wallet cash flow.
 out.status=external>0n?'SWAP_WITH_EXTERNAL_TRANSFERS':'SINGLE_SWAP_CASH_FLOW_CANDIDATE';
 out.trade={mint:change.mint,side,baseRaw:base,quoteRaw:quote,cashLamports:(BigInt(cash)<0n?-BigInt(cash):BigInt(cash)).toString(),
  feeLamports:fee,feeFields,externalTransferLamports:external.toString(),attribution:external>0n?'TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS':'ISOLATED_SWAP_CASH_FLOW',observedEventKey:compatible.length===1?compatible[0].eventKey:null,program:e.program,
  quoteDifferenceLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))-BigInt(quote)).toString(),
  quoteDifferenceExcludingNetworkFeeLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))-BigInt(quote)+(side==='buy'?-BigInt(fee):BigInt(fee))).toString(),usd:null};
 return out;
}
// Conditional SOL FIFO for observed cash-flow candidates. Unknown acquisitions,
// account discontinuities, ambiguous slots and other transfers invalidate basis.
// No historical USD price is fabricated from a current oracle.
export function reconstructHistory(records,{includeExternalTransfers=false}={}){
 const rows=[...records].sort((a,b)=>a.slot-b.slot||a.signature.localeCompare(b.signature));
 const slotCounts=new Map();for(const r of rows)slotCounts.set(r.slot,(slotCounts.get(r.slot)||0)+1);
 const states=new Map();let matched=0,unknown=0,net=0n,fees=0n,failedFees=0n,breaks=0,ambiguous=0,eligible=0,missing=0,unclassifiedDisposals=0,unknownOpeningBasis=0;
 const outcomes=[];
 const reset=s=>{s.lots=[];s.qty=0n};
 for(const r of rows){
  if(r.status==='FAILED_TRANSACTION'){if(raw(r.feeLamports))failedFees+=BigInt(r.feeLamports);continue}
  if(!r.balance||r.balance.tokenEvidencePartial){missing++;for(const s of states.values()){reset(s);s.accounts.clear()}continue}
  if(raw(r.balance.networkFeeLamports))fees+=BigInt(r.balance.networkFeeLamports);
  const ordered=slotCounts.get(r.slot)===1;if(!ordered)ambiguous++;
  for(const t of r.balance.tokenDeltas||[]){
   if(t.mint===SOL)continue;
   let s=states.get(t.mint);if(!s){s={mint:t.mint,lots:[],qty:0n,accounts:new Map(),discontinuities:0};states.set(t.mint,s)}
   let consistent=ordered;
   const opening=new Map(s.accounts);
   for(const a of t.accounts){
    if(s.accounts.has(a.address)&&s.accounts.get(a.address)!==a.preRaw){consistent=false;breaks++;s.discontinuities++}
    // An unseen account with nonzero opening inventory has unknown basis.
    if(!s.accounts.has(a.address)&&a.preRaw!=='0')consistent=false;
    opening.set(a.address,a.preRaw);s.accounts.set(a.address,a.postRaw);
   }
   const tr=r.trade?.mint===t.mint&&(includeExternalTransfers||r.trade.attribution!=='TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS')?r.trade:null;
   if(tr)eligible++;
   const preTotal=[...opening.values()].reduce((n,x)=>n+BigInt(x),0n);
   if(preTotal!==s.qty){consistent=false;unknownOpeningBasis++}
   if(!tr&&BigInt(t.delta)<0n)unclassifiedDisposals++;
   if(!consistent||!tr&&t.delta!=='0'){reset(s);if(tr?.side==='sell')unknown++;continue}
   if(!tr)continue;
   const q=BigInt(tr.baseRaw),cash=BigInt(tr.cashLamports);
   if(tr.side==='buy'){s.lots.push({q,cash,blockTime:r.blockTime});s.qty+=q;continue}
   if(q>s.qty){unknown++;reset(s);continue}
   let left=q,cost=0n,age=0n,knownAge=Number.isSafeInteger(r.blockTime);
   while(left>0n){const l=s.lots[0],take=left<l.q?left:l.q,part=l.cash*take/l.q;cost+=part;if(Number.isSafeInteger(l.blockTime)&&knownAge&&r.blockTime>=l.blockTime)age+=take*BigInt(r.blockTime-l.blockTime);else knownAge=false;l.cash-=part;l.q-=take;left-=take;s.qty-=take;if(l.q===0n)s.lots.shift()}
   const pnl=cash-cost;net+=pnl;matched++;outcomes.push({mint:t.mint,signature:r.signature,slot:r.slot,pnlLamports:pnl.toString(),costLamports:cost.toString(),proceedsLamports:cash.toString(),holdingSeconds:knownAge?Number(age/q):null});
  }
 }
 return {version:HISTORY_VERSION,includeExternalTransfers,transactions:rows.length,cashFlowCandidates:eligible,matchedSales:matched,unknownSales:unknown,
  matchedCashFlowPnlLamports:matched?net.toString():null,networkFeesLamports:fees.toString(),failedTransactionFeesLamports:failedFees.toString(),
  discontinuities:breaks,ambiguousTransactions:ambiguous,partialTransactions:missing,unclassifiedDisposals,unknownOpeningBasis,netProfitVerified:false,inventoryVerified:false,
  positions:[...states.values()].map(s=>({mint:s.mint,knownObservedRaw:s.qty.toString(),lastTouchedAccounts:[...s.accounts].map(([address,raw])=>({address,raw})),discontinuities:s.discontinuities})),outcomes,
  note:'Conditional SOL cash-flow FIFO of isolated direct swaps; missing address/owned-account history and unknown basis remain. Fees already included in cash flows, not deducted twice. Failed fees separately reported. Not lifetime net profit.'};
}

const quant=(v,p)=>{if(!v.length)return null;const a=[...v].sort((x,y)=>x-y),i=(a.length-1)*p,l=Math.floor(i);return a[l]+(a[Math.ceil(i)]-a[l])*(i-l)};
export function historyFingerprint(records,ledger){
 const trades=records.filter(r=>r.trade&&r.trade.attribution!=='TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS').sort((a,b)=>a.slot-b.slot||a.signature.localeCompare(b.signature));
 const sizes=new Map(),mints=new Map(),intervals=[],repeatBuys=new Map(),sessions=new Map();
 let prior=null,buys=0,sells=0,reentries=0,netBuy=0n,netSell=0n;
 for(const r of trades){
  const t=r.trade;let x=mints.get(t.mint);if(!x){x={buys:0,sells:0,lastSide:null,lastSlot:null};mints.set(t.mint,x)}
  if(t.side==='buy'){
   buys++;netBuy+=BigInt(t.cashLamports);sizes.set(t.quoteRaw,(sizes.get(t.quoteRaw)||0)+1);
   if(x.lastSide==='sell'&&x.lastSlot<r.slot)reentries++;
   x.buys++;repeatBuys.set(t.mint,x.buys);
  }else{sells++;netSell+=BigInt(t.cashLamports);x.sells++}
  x.lastSide=t.side;x.lastSlot=r.slot;
  if(Number.isSafeInteger(r.blockTime)){
   if(prior!==null&&r.blockTime>=prior)intervals.push(r.blockTime-prior);
   prior=r.blockTime;const h=new Date(r.blockTime*1000).getUTCHours();sessions.set(h,(sessions.get(h)||0)+1);
  }
 }
 const mode=[...sizes].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0];
 const holding=ledger.outcomes.map(x=>x.holdingSeconds).filter(Number.isFinite);
 return {version:'MI4C-STRATEGY-FP-1',source:'FINALIZED_ADDRESS_HISTORY_CASH_FLOW_CANDIDATES',buys,sells,distinctMints:mints.size,
  reentryTransitions:reentries,repeatedBuyMints:[...repeatBuys.values()].filter(x=>x>=2).length,modalQuoteLamports:mode?.[0]??null,
  modalBuyShare:buys?(mode?.[1]??0)/buys:null,medianIntervalSeconds:quant(intervals,.5),medianMatchedHoldingSeconds:quant(holding,.5),
  matchedHoldingSamples:holding.length,matchedUnder60Seconds:holding.filter(x=>x<60).length,matchedUnder300Seconds:holding.filter(x=>x<300).length,
  grossCashBuyLamports:netBuy.toString(),grossCashSellLamports:netSell.toString(),utcHours:[...sessions].sort((a,b)=>a[0]-b[0]).map(([hour,count])=>({hour,count})),
  conditionalPnlLamports:ledger.matchedCashFlowPnlLamports,netProfitVerified:false,coverageComplete:false,
  note:'Descriptive recovered direct-swap activity; no inferred strategy intent, automatic execution, verified profit or common ownership.'};
}
