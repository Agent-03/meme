// MI.4C-DISC: descriptive research only, no trading recommendations.
import {compareFingerprints} from './wallet-fingerprint.mjs';
const sum=xs=>xs.reduce((a,b)=>a+b,0);
// Exact binomial upper tail, evaluated in log space to avoid overflow.
// Exploratory only: mint outcomes need not be independent.
export function signTail(wins,losses){
 const n=wins+losses;if(!n)return null;
 let log=-n*Math.log(2),tail=0;
 for(let i=0;i<=n;i++){
  if(i>=wins)tail+=Math.exp(log);
  if(i<n)log+=Math.log(n-i)-Math.log(i+1);
 }
 return Math.min(1,tail);
}
export function researchSummary(wallet,rows,b,a){
 const tx=new Map();
 for(const r of rows){if(r.side!=='buy')continue;let t=tx.get(r.signature);
  if(!t){t={signature:r.signature,slot:r.slot,at:r.receivedAt,events:0,usd:0,unpriced:0};tx.set(r.signature,t)}
  t.events++;if(Number.isFinite(r.grossUsd))t.usd+=r.grossUsd;else t.unpriced++;
 }
 const whale=[...tx.values()].filter(x=>!x.unpriced).sort((x,y)=>y.usd-x.usd||x.signature.localeCompare(y.signature))[0]||null;
 const n=a.pricedMatchedSells||0,sales=rows.filter(r=>r.side==='sell').length;
 const outcomes=(a.matchedOutcomes||[]).slice().sort((x,y)=>x.slot-y.slot||x.eventKey.localeCompare(y.eventKey));
 // Split by slot, not individual events; never split a same-slot group.
 const cut=outcomes[Math.floor(outcomes.length/2)]?.slot;
 const early=outcomes.filter(x=>x.slot<cut),late=outcomes.filter(x=>x.slot>=cut);
 const pnl=x=>x.length?sum(x.map(r=>r.pnlUsd)):null;
 const mints=new Set(outcomes.map(x=>x.mint)).size;
 const matchShare=sales?n/sales:null;
 const seen=new Set(rows.filter(r=>r.slot<cut).map(r=>r.mint)),newMintPnl=new Map();
 for(const r of late)if(!seen.has(r.mint))newMintPnl.set(r.mint,(newMintPnl.get(r.mint)||0)+r.pnlUsd);
 const independentCandidateValues=[...newMintPnl.values()];
 const mintWins=independentCandidateValues.filter(x=>x>0).length,mintLosses=independentCandidateValues.filter(x=>x<0).length;
 const exploratoryP=signTail(mintWins,mintLosses);
 const gates={sample:n>=30,diversity:mints>=10,matchCoverage:matchShare!==null&&matchShare>=.8,
  chronologicalConsistency:early.length>=15&&late.length>=15&&pnl(early)>0&&pnl(late)>0,
  exploratoryNewMintHoldout:mintWins+mintLosses>=10&&exploratoryP!==null&&exploratoryP<=.05};
 const eligible=Object.values(gates).every(Boolean);
 const fixed=b.fixedSizing.byQuote.find(x=>x.fixedSizeEvidence&&new Set(rows.filter(r=>r.side==='buy'&&r.quoteSymbol===x.quote&&r.quoteRaw===x.modalRaw).map(r=>r.signature)).size>=5);
 const f=b.frequency;
 const fast=f.rateTransactions>=10&&f.observedSpanSeconds>=10&&f.transactionsPerMinute>=20;
 return {wallet,observations:rows.length,lastSeen:rows.reduce((latest,r)=>Math.max(latest,r.chainAt),-Infinity),behavior:b,
  whale:whale&&whale.usd>=1000?whale:null,systematic:!!fixed,systematicQuote:fixed?.quote??null,fast,
  qualification:{status:eligible?'DESCRIPTIVE_RESEARCH_ELIGIBLE':'INSUFFICIENT_OR_FAILED_GATES',gates,
   pricedMatchedSells:n,saleEvents:sales,matchShare,matchedMints:mints,earlyGrossUsd:pnl(early),lateGrossUsd:pnl(late),
   holdoutNewMints:newMintPnl.size,holdoutDefinition:'NO_OBSERVED_ACTIVITY_BEFORE_SPLIT_SLOT',holdoutMintWins:mintWins,holdoutMintLosses:mintLosses,exploratorySignP:exploratoryP,
   statisticalNote:'Chronological split uses matched outcomes; new mints must have no earlier observed activity. Unadjusted exploratory sign tail on new-mint outcomes. Dependence, selection bias and multiple testing are not controlled; not verified statistical significance.',
   grossPnlUsd:a.observedGrossPnlUsd,grossReturn:a.observedGrossReturn,netProfitVerified:false,statisticalEdgeVerified:false},
  note:'Research defaults, not proof of bot activity, profitability or statistical significance.'};
}
export function clusterProfiles(profiles,threshold=.85){
 const groups=[];
 for(const p of [...profiles].sort((a,b)=>a.wallet.localeCompare(b.wallet))){
  if(p.observations<10)continue;
  const g=groups.find(g=>g.every(q=>{const c=compareFingerprints(p.behavior,q.behavior);return c&&c.dimensions>=4&&c.similarity>=threshold}));
  if(g)g.push(p);else groups.push([p]);
 }
 return groups.filter(g=>g.length>1).map(g=>{
  const pairs=[];for(let i=0;i<g.length;i++)for(let j=i+1;j<g.length;j++)pairs.push(compareFingerprints(g[i].behavior,g[j].behavior).similarity);
  return {members:g.map(p=>p.wallet),minimumSimilarity:Math.min(...pairs),threshold,ownershipInferred:false,coordinationVerified:false};
 });
}
