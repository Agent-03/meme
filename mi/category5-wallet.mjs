// Category 5 research model. Reuse legacy wallet algorithms, not the old database/runtime.
import {accountObservedTrades} from './wallet-accounting.mjs';
import {fingerprint} from './wallet-fingerprint.mjs';
import {researchSummary} from './wallet-discovery.mjs';
import {deriveHistoryEvidence,reconstructHistory,historyFingerprint} from './wallet-history-accounting.mjs';
import {reconcileTransaction} from './wallet-reconcile.mjs';
import {decodeTransactionEvents,base58Decode} from './native-decoder.mjs';
import {rawFifo} from './category5-raw-fifo.mjs';
export const VERSION='RUST-CATEGORY5-1';
export const SOL='So11111111111111111111111111111111111111112';
export const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export function need(ok,reason){if(!ok)throw Error(reason)}
export function key(s,n=32){return typeof s==='string'&&s.length<=88&&base58Decode(s)?.length===n}
export const raw=s=>typeof s==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(s)&&BigInt(s)<=18446744073709551615n;
const safe=n=>Number.isSafeInteger(n)&&n>=0;
export function validateTrade(r,cursor){
 need(r.type==='trade'&&/^[a-f0-9]{64}$/.test(r.eventKey)&&key(r.wallet)&&key(r.mint)&&key(r.pair)&&key(r.signature,64),'invalid trade identity');
 need([r.slot,r.chainAt,r.receivedAt,r.receiptId,r.ordinal].every(safe)&&r.receiptId>0&&r.receiptId<=cursor&&r.chainAt>0&&r.receivedAt>0,'invalid trade provenance');
 need(['buy','sell'].includes(r.side)&&['SOL','USDC'].includes(r.quoteSymbol)&&raw(r.baseRaw)&&raw(r.quoteRaw)&&BigInt(r.baseRaw)>0n&&BigInt(r.quoteRaw)>0n,'invalid trade amount');
 need(typeof r.payload==='string'&&/^(?:[a-f0-9]{2}){8,}$/.test(r.payload)&&r.eventUser===r.wallet&&r.eventBase===r.baseRaw&&r.eventQuote===r.quoteRaw,'event and projection differ');
 need((r.program==='pumpfun'&&r.name==='TradeEvent'&&r.eventMint===r.mint)||(r.program==='pumpswap'&&r.name===(r.side==='buy'?'BuyEvent':'SellEvent')),'unsupported canonical venue');
 need(r.grossUsd===null||Number.isFinite(r.grossUsd)&&r.grossUsd>=0&&safe(r.oraclePublished)&&r.oraclePublished<=r.chainAt,'noncausal or invalid valuation');
 // Integer micro-USD conversion must be representable. Keep the original row in evidence;
 // only suppress unsafe derived valuation, not raw quantities.
 const usd=r.grossUsd!==null&&Number.isSafeInteger(Math.round(r.grossUsd*1e6))?r.grossUsd:null;
 return {...r,grossUsd:usd,baseDecimals:6,quoteMint:r.quoteSymbol==='SOL'?SOL:USDC,quoteDecimals:r.quoteSymbol==='SOL'?9:6,segment:'OBSERVED_CAPTURE_GAPS_UNVERIFIED'};
}
export function flows(rows){
 const out={};
 for(const r of rows){const x=out[r.quoteSymbol]??={buyCount:0,sellCount:0,buyQuote:0n,sellQuote:0n,buyBase:0n,sellBase:0n};
  if(r.side==='buy'){x.buyCount++;x.buyQuote+=BigInt(r.quoteRaw);x.buyBase+=BigInt(r.baseRaw)}else{x.sellCount++;x.sellQuote+=BigInt(r.quoteRaw);x.sellBase+=BigInt(r.baseRaw)}}
 return Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)).map(([q,x])=>[q,Object.fromEntries(Object.entries(x).map(([k,v])=>[k,typeof v==='bigint'?String(v):v]))]));
}
// Convert the actual emitted profile's exact quote/side buckets into the independent
// canonical conservation schema. Never infer profile totals from its input rows.
export function profileFlowBuckets(p){
 need(Number.isSafeInteger(p.observations)&&p.observations>0&&p.rawFlows&&typeof p.rawFlows==='object'&&!Array.isArray(p.rawFlows),'invalid profile count/flows');
 const buckets={};let count=0;
 const quantity=s=>typeof s==='string'&&/^(0|[1-9][0-9]{0,31})$/.test(s);
 for(const [sym,x] of Object.entries(p.rawFlows)){
  need(['SOL','USDC'].includes(sym)&&x&&typeof x==='object','invalid profile quote bucket');
  for(const side of ['buy','sell']){
   const events=x[side+'Count'],base=x[side+'Base'],quote=x[side+'Quote'];
   need(Number.isSafeInteger(events)&&events>=0&&quantity(base)&&quantity(quote),'invalid exact profile flow');
   need(events===0?base==='0'&&quote==='0':BigInt(base)>0n&&BigInt(quote)>0n,'inconsistent profile flow');
   if(events)buckets[sym+':'+side]={events,base:BigInt(base),quote:BigInt(quote)};
   count+=events;need(Number.isSafeInteger(count),'profile count overflow');
  }
 }
 need(count===p.observations,'profile flow count mismatch');
 return buckets;
}
export function profile(wallet,rows,marks,asof){
 need(rows.length>0&&rows.every(r=>r.wallet===wallet),'wrong wallet population');
 const accounting=accountObservedTrades(rows),behavior=fingerprint(rows,accounting),research=researchSummary(wallet,rows,behavior,accounting);
 const rawLedger=rawFifo(rows,marks,asof);
 const {positions:usdPositions,matchedOutcomes:usdOutcomes,...usdSummary}=accounting;
 const {positions,outcomes,...rawSummary}=rawLedger;
 const {behavior:unused,...researchSummaryOnly}=research;void unused;
 return {version:VERSION,wallet,observations:rows.length,rawFlows:flows(rows),observedUsd:usdSummary,behavior,research:researchSummaryOnly,rawLedger:rawSummary,positions,outcomes,usdPositions,usdOutcomes,
  inventoryVerified:false,netProfitVerified:false,coverageComplete:false,automationVerified:false};
}
// Preserve participant/signing/fee-payer distinctions. The existing mediated
// verifier requires exact nested native event and owner flow; no new permissive route.
export function nativeRecord(tx,wallet,signature,slot,observed,decoded,{nonceResearch=false}={}){
 const evidence=deriveHistoryEvidence(tx,{wallet,signature,slot,observed,nonceResearch});
 if(!evidence)return {wallet,signature,slot,status:'NATIVE_PARTICIPANT_EVIDENCE_UNAVAILABLE'};
 if(evidence.trade&&observed.length){
  const matched=observed.filter(r=>r.eventKey===evidence.trade.observedEventKey);
  if(matched.length!==1||decoded.events.filter(e=>e.payload===matched[0].payload&&e.program===matched[0].program&&e.fields.user===wallet).length!==1){
   evidence.status='ACCOUNT_CHANGES_ONLY';evidence.qualificationReason='CANONICAL_PAYLOAD_OR_OCCURRENCE_UNBOUND';evidence.trade=null;
   if(evidence.mediated)evidence.mediated={...evidence.mediated,qualified:false,reason:'CANONICAL_PAYLOAD_OR_OCCURRENCE_UNBOUND'};
  }
 }
 if(evidence.trade)evidence.canonicalEventBound=observed.length>0&&!!evidence.trade.observedEventKey;
 // Native USDC account changes are separate from legacy SOL cash-flow FIFO.
 // No wallet quote delta is equated to gross event amount or attributed fees.
 if(observed.length===1&&observed[0].quoteSymbol==='USDC'&&tx.meta.err===null&&!decoded.rejected&&!decoded.truncated&&!decoded.failedInvocation){
  const r=observed[0],all=decoded.events.filter(e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name));
  const balance=reconcileTransaction(tx,{wallet,signature,slot});
  const sign=r.side==='buy'?1n:-1n;
  const deltas=balance?.tokenDeltas??[],base=deltas.find(d=>d.mint===r.mint),quote=deltas.find(d=>d.mint===USDC);
  const roots=tx.transaction.message.instructions??[];
  const venue=roots.filter(i=>[PUMP,AMM].includes(i.programId));
  const direct=tx.transaction.message.accountKeys.some(k=>k?.pubkey===wallet&&k.signer===true)&&venue.length===1&&venue[0].programId===(r.program==='pumpfun'?PUMP:AMM);
  const allowed=roots.every(i=>[PUMP,AMM,'ComputeBudget111111111111111111111111111111','ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'].includes(i.programId));
  if(all.length===1&&all[0].payload===r.payload&&all[0].fields.user===wallet&&direct&&allowed&&balance&&!balance.tokenEvidencePartial&&base?.decimals===6&&quote?.decimals===6&&BigInt(base.delta)===sign*BigInt(r.baseRaw)&&BigInt(quote.delta)*sign<0n&&deltas.every(d=>[r.mint,USDC].includes(d.mint)||d.delta==='0')){
   evidence.usdcAccountFlow={status:'ISOLATED_DIRECT_USDC_ACCOUNT_FLOW_CANDIDATE',eventKey:r.eventKey,baseDeltaRaw:base.delta,quoteDeltaRaw:quote.delta,networkFeeLamports:balance.networkFeeLamports,feePayer:balance.feePayer,verifiedNetProfit:false,scope:'TRANSACTION_WIDE_OWNED_TOKEN_DELTAS'};
  }
 }
 return evidence;
}
export function nativeProfile(records){
 const ledger=reconstructHistory(records);
 const fp=historyFingerprint(records,ledger);
 return {...ledger,fingerprint:{...fp,source:'RETAINED_CONFIRMED_NATIVE_RECEIPTS_NOT_FINALIZED_ADDRESS_HISTORY'},historyComplete:false,coverageComplete:false};
}
// Forward membership is frozen before subsequent observations. Exclude late
// historical arrivals and any mint known before cutoff, even on replays.
export function forwardWindow(rows,cohort,priorMints,asOf){
 const pre=new Set(priorMints);
 for(const r of rows)if(r.receiptId<=cohort.cursor||r.slot<=cohort.cutoffSlot||r.receivedAt<=cohort.selectedAt||r.chainAt<cohort.selectedAt)pre.add(r.mint);
 const future=rows.filter(r=>r.receiptId>cohort.cursor&&r.slot>cohort.cutoffSlot&&r.receivedAt>cohort.selectedAt&&r.chainAt>=cohort.selectedAt&&r.chainAt<cohort.deadlineAt&&r.receivedAt<=asOf&&!pre.has(r.mint));
 const ledger=rawFifo(future),first=new Map();
 for(const x of [...ledger.outcomes].sort((a,b)=>a.slot-b.slot||a.eventKey.localeCompare(b.eventKey)))if(!first.has(x.mint))first.set(x.mint,x);
 const sample=[...first.values()].slice(0,20);
 return {futureEvents:future.length,distinctNewMints:new Set(future.map(r=>r.mint)).size,matchedNewMints:first.size,first20:sample,
  wins:sample.filter(x=>BigInt(x.pnlRaw)>0n).length,losses:sample.filter(x=>BigInt(x.pnlRaw)<0n).length,ties:sample.filter(x=>BigInt(x.pnlRaw)===0n).length,
  deadlineAt:cohort.deadlineAt,status:asOf<cohort.deadlineAt?'COLLECTING_FIXED_WINDOW':'WINDOW_ELAPSED_COVERAGE_UNVERIFIED',statisticalEdgeVerified:false,netProfitVerified:false};
}
