// DISC.3: historical evidence is separate from live signals and receipts.
import {decodeTransactionEvents} from './native-decoder.mjs';
import {reconcileTransaction} from './wallet-reconcile.mjs';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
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
 const events=decoded.events.filter(e=>e.fields.user===wallet&&(e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name)));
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
 if(events.length!==1||changes.length!==1||cash===null||r.tokenEvidencePartial||decoded.rejected||decoded.truncated||decoded.failedInvocation)return out;
 const e=events[0],f=e.fields,change=changes[0],side=e.program==='pumpfun'?(f.is_buy?'buy':'sell'):e.name==='BuyEvent'?'buy':'sell';
 const base=e.program==='pumpfun'?f.token_amount:side==='buy'?f.base_amount_out:f.base_amount_in;
 const quote=e.program==='pumpfun'?f.quote_amount:side==='buy'?f.quote_amount_in:f.quote_amount_out;
 if(!raw(base)||!raw(quote)||BigInt(base)<=0n||BigInt(quote)<=0n||BigInt(change.delta)!==(side==='buy'?1n:-1n)*BigInt(base))return out;
 const compatible=observed.filter(x=>x.wallet===wallet&&x.signature===signature&&x.slot===slot&&x.mint===change.mint&&x.side===side&&x.baseRaw===base&&x.quoteRaw===quote&&x.program===e.program);
 const nativeSol=e.program==='pumpfun'&&f.mint===change.mint&&[SOL,ZERO].includes(f.quote_mint);
 const observedSol=compatible.length===1&&compatible[0].quoteSymbol==='SOL';
 if(!nativeSol&&!observedSol)return out;
 // Only direct single-swap outer transactions, optional compute budget and
 // associated token creation. Reject arbitrary routing/transfer instructions.
 const ix=msg.instructions;
 if(!Array.isArray(ix)||ix.filter(i=>[PUMP,AMM].includes(i.programId)).length!==1||ix.some(i=>![PUMP,AMM,COMPUTE,ATA].includes(i.programId)))return out;
 if(side==='buy'&&BigInt(cash)>=0n||side==='sell'&&BigInt(cash)<=0n)return out;
 const fee=r.feePayer?r.networkFeeLamports:'0';if(!raw(fee))return out;
 const feeFields={};
 for(const k of ['fee','creator_fee','lp_fee','protocol_fee','coin_creator_fee','cashback','buyback_fee','user_quote_amount_in','user_quote_amount_out'])if(raw(f[k]))feeFields[k]=f[k];
 // Exact transaction-wide observed cash changes, not independent proof of
 // all instruction-level costs or complete wallet cash flow.
 out.status='SINGLE_SWAP_CASH_FLOW_CANDIDATE';
 out.trade={mint:change.mint,side,baseRaw:base,quoteRaw:quote,cashLamports:(BigInt(cash)<0n?-BigInt(cash):BigInt(cash)).toString(),
  feeLamports:fee,feeFields,observedEventKey:compatible.length===1?compatible[0].eventKey:null,program:e.program,
  quoteDifferenceLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))-BigInt(quote)).toString(),usd:null};
 return out;
}
// Conditional SOL FIFO for observed cash-flow candidates. Unknown acquisitions,
// account discontinuities, ambiguous slots and other transfers invalidate basis.
// No historical USD price is fabricated from a current oracle.
export function reconstructHistory(records){
 const rows=[...records].sort((a,b)=>a.slot-b.slot||a.signature.localeCompare(b.signature));
 const slotCounts=new Map();for(const r of rows)slotCounts.set(r.slot,(slotCounts.get(r.slot)||0)+1);
 const states=new Map();let matched=0,unknown=0,net=0n,fees=0n,failedFees=0n,breaks=0,ambiguous=0,eligible=0,missing=0;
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
   for(const a of t.accounts){
    if(s.accounts.has(a.address)&&s.accounts.get(a.address)!==a.preRaw){consistent=false;breaks++;s.discontinuities++}
    // An unseen account with nonzero opening inventory has unknown basis.
    if(!s.accounts.has(a.address)&&a.preRaw!=='0')consistent=false;
    s.accounts.set(a.address,a.postRaw);
   }
   const tr=r.trade?.mint===t.mint?r.trade:null;
   if(!consistent||!tr&&t.delta!=='0'){reset(s);if(tr?.side==='sell')unknown++;continue}
   if(!tr)continue;eligible++;
   const q=BigInt(tr.baseRaw),cash=BigInt(tr.cashLamports);
   if(tr.side==='buy'){s.lots.push({q,cash});s.qty+=q;continue}
   if(q>s.qty){unknown++;reset(s);continue}
   let left=q,cost=0n;
   while(left>0n){const l=s.lots[0],take=left<l.q?left:l.q,part=l.cash*take/l.q;cost+=part;l.cash-=part;l.q-=take;left-=take;s.qty-=take;if(l.q===0n)s.lots.shift()}
   const pnl=cash-cost;net+=pnl;matched++;outcomes.push({mint:t.mint,signature:r.signature,slot:r.slot,pnlLamports:pnl.toString()});
  }
 }
 return {version:HISTORY_VERSION,transactions:rows.length,cashFlowCandidates:eligible,matchedSales:matched,unknownSales:unknown,
  matchedCashFlowPnlLamports:matched?net.toString():null,networkFeesLamports:fees.toString(),failedTransactionFeesLamports:failedFees.toString(),
  discontinuities:breaks,ambiguousTransactions:ambiguous,partialTransactions:missing,netProfitVerified:false,inventoryVerified:false,
  positions:[...states.values()].map(s=>({mint:s.mint,knownObservedRaw:s.qty.toString(),lastTouchedAccounts:[...s.accounts].map(([address,raw])=>({address,raw})),discontinuities:s.discontinuities})),outcomes,
  note:'Conditional SOL cash-flow FIFO of isolated direct swaps; missing address/owned-account history and unknown basis remain. Fees already included in cash flows, not deducted twice. Failed fees separately reported. Not lifetime net profit.'};
}
