// DR.7 — descriptive analysis of completed, entirely MODEL_ONLY DR.5
// positions. No invented P&L on unresolved positions, no causal strategy
// claim, no statistical significance promised by small samples.
import {DIP_ENTRY_MODELS} from './dip-entry-research.mjs';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const round=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const sorted=a=>[...a].sort((x,y)=>x-y);
const quantile=(a,p)=>{if(!a.length)return null;
 const s=sorted(a),n=(s.length-1)*p,i=Math.floor(n);
 return s[i]+(s[Math.min(i+1,s.length-1)]-s[i])*(n-i);
};
function bootstrap(values,{iterations=400,seed=4815}={}){
 if(values.length<2)return {lower95Usd:null,upper95Usd:null,
  method:'INSUFFICIENT_SAMPLE'};
 let x=seed>>>0;
 const rand=()=>{x=(Math.imul(1664525,x)+1013904223)>>>0;return x/4294967296};
 const results=[];
 for(let i=0;i<iterations;i++){
  let sum=0;
  for(let j=0;j<values.length;j++)sum+=values[Math.floor(rand()*values.length)];
  results.push(sum/values.length);
 }
 return {lower95Usd:round(quantile(results,.025)),
  upper95Usd:round(quantile(results,.975)),
  method:'DETERMINISTIC_IID_BOOTSTRAP_DESCRIPTIVE',
  caveat:'IID bootstrap ignores regime correlation, skipped entries, fills not verified and overlapping tokens. Not a confidence bound on live returns.'};
}
function maxDrawdown(closed,starting=1000){
 let equity=starting,peak=starting,max=0;
 for(const x of closed){equity+=x.modeledNetUsd;
  peak=Math.max(peak,equity);
  max=Math.max(max,peak>0?(peak-equity)/peak*100:100);
 }
 return round(max);
}
function summarizeModel(model,closed,account){
 const sortedClosed=[...closed].sort((a,b)=>
  a.terminalAt-b.terminalAt||a.id.localeCompare(b.id));
 const profit=sortedClosed.map(x=>x.modeledNetUsd);
 const stress=sortedClosed.map(x=>x.stressNetUsd);
 const n=profit.length;
 const allValid=sortedClosed.every(x=>finite(x.modeledNetUsd)&&
  finite(x.stressNetUsd)&&finite(x.entryAt)&&finite(x.terminalAt)&&
  x.terminalAt>=x.entryAt);
 if(!allValid)throw Error('Invalid DR7 fully-modeled closed receipt');
 const winners=profit.filter(x=>x>0),losers=profit.filter(x=>x<0);
 const grossPositive=winners.reduce((n,x)=>n+x,0);
 const grossNegative=-losers.reduce((n,x)=>n+x,0);
 const sum=a=>round(a.reduce((n,x)=>n+x,0));
 const topWinner=winners.length?Math.max(...winners):0;
 const pnl=sum(profit);
 const foldCounts=[[],[],[]];
 for(let i=0;i<n;i++)foldCounts[Math.min(2,Math.floor(i*3/Math.max(1,n)))]
  .push(sortedClosed[i].modeledNetUsd);
 const folds=foldCounts.map((v,i)=>({
  ordinal:i+1,n:v.length,meanUsd:round(mean(v)),totalUsd:sum(v)
 }));
 return {
  model,closed:n,modeledOnly:true,verifiedFills:0,
  blocked:account?.blocked??null,unresolved:account?.unresolved??null,
  open:account?.currentOpen??null,
  totalModelNetUsd:pnl,totalStressNetUsd:sum(stress),
  meanNetUsd:round(mean(profit)),meanStressNetUsd:round(mean(stress)),
  medianNetUsd:round(quantile(profit,.5)),
  winRatePct:n?round(100*winners.length/n):null,
  wins:winners.length,losses:losers.length,breakeven:n-winners.length-losers.length,
  profitFactor:!n||!grossNegative?null:round(grossPositive/grossNegative),
  maxModeledDrawdownPct:n?maxDrawdown(sortedClosed,
   account?.startingCashUsd??1000):null,
  bootstrapMean:bootstrap(profit),
  bootstrapStressMean:bootstrap(stress,{seed:4838}),
  concentrationOfWinsPct:n&&pnl>0?
   round(100*topWinner/pnl):null,
  netWithoutLargestWinUsd:n?round(pnl-topWinner):null,
  timeFolds:folds,
  firstEntryAt:n?sortedClosed[0].entryAt:null,
  lastClosedAt:n?sortedClosed.at(-1).terminalAt:null,
  uniqueMints:new Set(sortedClosed.map(x=>x.mint)).size,
  uniqueResearchEpisodes:new Set(sortedClosed.map(x=>x.groupId)).size,
  note:n<30?'LOW_SAMPLE — directional conclusions inappropriate':
   'Descriptive MODEL_ONLY subset, not verified tradable strategy performance.'
 };
}
export function analyzeDipStrategyResearch(paper,{minExplorationSamples=30,
 maxReturnedClosed=100}={}){
 const closed=Array.isArray(paper?.modelClosedPositions)?
  paper.modelClosedPositions.filter(x=>
   x?.confirmedModelOnly===true&&x?.verifiedRealFill===false&&
   DIP_ENTRY_MODELS.includes(x.model)&&finite(x.modeledNetUsd)&&
   finite(x.stressNetUsd)&&finite(x.entryAt)&&finite(x.terminalAt)):[];
 const modelStats=DIP_ENTRY_MODELS.map(m=>
  summarizeModel(m,closed.filter(x=>x.model===m),paper?.accounts?.[m]));
 const paired=new Map();
 for(const p of closed){
  if(!paired.has(p.groupId))paired.set(p.groupId,new Map());
  paired.get(p.groupId).set(p.model,p);
 }
 const pairComparisons=[];
 for(let a=0;a<DIP_ENTRY_MODELS.length;a++)
  for(let b=a+1;b<DIP_ENTRY_MODELS.length;b++){
   const first=DIP_ENTRY_MODELS[a],second=DIP_ENTRY_MODELS[b];
   const pairs=[...paired.values()].filter(g=>g.has(first)&&g.has(second))
    .map(g=>round(g.get(first).modeledNetUsd-
     g.get(second).modeledNetUsd));
   pairComparisons.push({first,second,pairedEpisodes:pairs.length,
    averageDifferenceUsd:round(mean(pairs)),
    caution:'Comparing only jointly modeled episodes is selection-biased. No statistically valid winner claim.'});
  }
 return {
  phase:'DR7_STRATEGY_COMPARISON',version:1,researchOnly:true,
  realTradeEvidence:false,validatedProfitableEdge:false,
  dataLabel:'MODEL_ONLY_COMPLETED_SUBSET',
  exclusions:{
   open:paper?.metrics?.open??null,
   unresolved:paper?.metrics?.unresolved??null,
   blocked:paper?.metrics?.blocked??null,
   unverifiedExitObservations:paper?.metrics?.unverifiedExitObservations??null,
   actualVerifiedFills:0
  },
  minExplorationSamples,
  models:modelStats.map(x=>({
   ...x,explorationSampleSufficient:x.closed>=minExplorationSamples
  })),
  pairComparisons,
  closedReceipts:closed.slice(-maxReturnedClosed),
  cautions:[
   'Only completely modelled entry+exit receipt pairs count; blocked, unresolved and open trades are excluded, which can bias results.',
   'Synthetic constant-product reserves and hypothetical fees cannot establish executable returns, trade liquidity or actual fills.',
   'Distinct wallet owners and sell routes remain unknown; no causal inference that a reclaim is profitable.',
   'Multiple models share episodes. Pair comparisons are descriptive and not independent experiments.',
   'Outlier removal, stress P&L, chronological fold stability and independent forward validation are required before qualification.'
  ]
 };
}
