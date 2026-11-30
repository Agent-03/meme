// Prospective observed-only follow-up: selection checkpoint is persisted
// before new activity, never optimized retrospectively.
import {accountObservedTrades} from './wallet-accounting.mjs';
import {signTail} from './wallet-discovery.mjs';
export function forwardEvidence(rows,cohort){
 if(!cohort)return null;
 const prior=rows.filter(r=>r.receivedAt<=cohort.selectedAt||r.slot<=cohort.cutoffSlot||r.chainAt<cohort.selectedAt);
 const oldMints=new Set(prior.map(r=>r.mint));
 const future=rows.filter(r=>r.receivedAt>cohort.selectedAt&&r.slot>cohort.cutoffSlot&&r.chainAt>=cohort.selectedAt&&!oldMints.has(r.mint));
 const a=accountObservedTrades(future);
 const outcomes=[...a.matchedOutcomes].sort((x,y)=>x.slot-y.slot||x.eventKey.localeCompare(y.eventKey));
 const first=new Map();for(const x of outcomes)if(!first.has(x.mint))first.set(x.mint,x);
 const sample=[...first.values()].slice(0,20);
 const wins=sample.filter(x=>x.pnlUsd>0).length,losses=sample.filter(x=>x.pnlUsd<0).length;
 return {selectedAt:cohort.selectedAt,cutoffSlot:cohort.cutoffSlot,selectedObservations:cohort.selectedObservations,
  futureReceipts:future.length,matchedSales:a.pricedMatchedSells,matchedMints:first.size,first20MintOutcomes:sample.length,
  wins,losses,ties:sample.length-wins-losses,grossPnlUsd:a.observedGrossPnlUsd,
  first20GrossUsd:sample.length?sample.reduce((n,x)=>n+x.pnlUsd,0):null,
  exploratorySignP:sample.length===20?signTail(wins,losses):null,
  status:sample.length===20?'EXPLORATORY_FIXED_SAMPLE_AVAILABLE':'COLLECTING_FORWARD_OBSERVATIONS',
  netProfitVerified:false,statisticalEdgeVerified:false,
  note:'Selection frozen at first eligible snapshot; first priced matched sale on each newly observed mint after checkpoint. Late/missing events can revise results. No fees, full inventory or family-wise inference.'};
}
