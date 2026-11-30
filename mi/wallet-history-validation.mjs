import {reconstructHistory} from './wallet-history-accounting.mjs';
import {signTail} from './wallet-discovery.mjs';
// Fixed chronological horizon and alpha-spending order. This controls the
// nominal family-wise threshold only under the sign test's assumptions.
// Address history cannot prove independence or all-wallet completeness.
export const VALIDATION_VERSION='MI4C-HISTORY-FORWARD-3';
export function selectHistoryCohort(records,ledger,now,ordinal){
 const outcomes=ledger.outcomes;
 // Mediated account cash flow is not entity net income. Do not promote a
 // cohort on the basis of a ledger with unallocated third-party costs.
 if(ledger.mediated?.candidates>0)return null;
 if(outcomes.length<30||new Set(outcomes.map(x=>x.mint)).size<10||ledger.unknownSales+ledger.unclassifiedDisposals>outcomes.length/4||ledger.partialTransactions>0)return null;
 const midpoint=Math.floor(outcomes.length/2),sum=x=>x.reduce((n,r)=>n+BigInt(r.pnlLamports),0n);
 if(sum(outcomes.slice(0,midpoint))<=0n||sum(outcomes.slice(midpoint))<=0n)return null;
 let cutoffSlot=0;const priorMints=new Set();
 for(const r of records){cutoffSlot=Math.max(cutoffSlot,r.slot);for(const t of r.balance?.tokenDeltas||[])priorMints.add(t.mint)}
 return {version:VALIDATION_VERSION,selectedAt:now,cutoffSlot,deadlineAt:now+7*86400000,ordinal,
  alpha:.05/(ordinal*(ordinal+1)),fixedMintSample:20,priorMints:[...priorMints].sort(),
  selectionMatchedSales:outcomes.length};
}
export function evaluateHistoryCohort(records,cohort,{now,coverageReady=false}={}){
 if(!cohort)return null;
 if(cohort.version&&cohort.version!==VALIDATION_VERSION)return {status:'LEGACY_COHORT_REQUIRES_REQUALIFICATION',statisticalEdgeVerified:false,netProfitVerified:false,pValue:null};
 const stream=typeof records==='function'?records:()=>records;
 // Never use missing block timestamps to assert a complete forward window.
 const prior=new Set(cohort.priorMints);
 for(const r of stream())if(r.slot<=cohort.cutoffSlot||!Number.isSafeInteger(r.blockTime)||r.blockTime*1000<cohort.selectedAt)
  for(const t of r.balance?.tokenDeltas||[])prior.add(t.mint);
 function* window(){for(const r of stream())if(r.slot>cohort.cutoffSlot&&Number.isSafeInteger(r.blockTime)&&r.blockTime*1000>=cohort.selectedAt&&r.blockTime*1000<cohort.deadlineAt)yield r}
 // Reconstruct *all* transactions in the window; unclassified events must
 // still break inventory continuity. New-mint selection is applied only
 // after accounting.
 const ledger=reconstructHistory(window(),{presorted:typeof records==='function'}),first=new Map();
 for(const x of ledger.outcomes)if(!prior.has(x.mint)&&!first.has(x.mint))first.set(x.mint,x);
 if(ledger.mediated?.candidates>0)return {status:'MEDIATED_COST_ATTRIBUTION_UNVERIFIED',statisticalEdgeVerified:false,netProfitVerified:false,pValue:null};
 const sample=[...first.values()].slice(0,cohort.fixedMintSample);
 const wins=sample.filter(x=>BigInt(x.pnlLamports)>0n).length,losses=sample.filter(x=>BigInt(x.pnlLamports)<0n).length;
 const closed=now>=cohort.deadlineAt;
 const p=closed&&coverageReady&&sample.length===cohort.fixedMintSample?signTail(wins,losses):null;
 return {version:VALIDATION_VERSION,selectedAt:cohort.selectedAt,deadlineAt:cohort.deadlineAt,ordinal:cohort.ordinal,alpha:cohort.alpha,
  fixedMintSample:cohort.fixedMintSample,sample:sample.length,wins,losses,ties:sample.length-wins-losses,
  pValue:p,nominalGate:p!==null&&p<=cohort.alpha,coverageReady,statisticalEdgeVerified:false,netProfitVerified:false,
  status:!closed?'COLLECTING_FIXED_WINDOW':!coverageReady?'WAITING_ADDRESS_HISTORY_EVIDENCE':sample.length<cohort.fixedMintSample?'INSUFFICIENT_FIXED_SAMPLE':'NOMINAL_EXPLORATORY_TEST_AVAILABLE',
  note:'Prespecified seven-day window, first 20 new-mint matched cash-flow outcomes, nominal alpha spending. Dependence, incomplete token-account history and wallet-selection bias are not eliminated.'};
}
