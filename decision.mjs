// Deterministic subscription/entry-watch decisions. Research heuristics, not buy orders.
import {rollup} from './market.mjs';
export const DEFAULT_RULES=Object.freeze({
 entryMinUsd:9000,entryMaxUsd:10000,screenMaxUsd:40000,
 minSampleMs:6500,maxSampleMs:27000,staleMs:18000,
 monitorMs:180000,entryMs:300000,minBuySol:0.35,
 minUniqueBuyers:3,minBuyShare:0.57,rugDropPct:0.4
});
const safeN=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const total=(a,key)=>a.reduce((sum,t)=>sum+(safeN(t[key])??0),0);
const normalize=(x,min,max)=>Math.max(min,Math.min(max,x));
export function analyzeToken(t,now=Date.now(),solUsd=null,rules=DEFAULT_RULES){
 const pinned=Number.isFinite(t.entryPinnedAt)&&!t.entryDismissed;
 const trades=t.trades||[],m5=rollup(trades,5000,now),m15=rollup(trades,15000,now),m30=rollup(trades,30000,now);
 const capUsd=safeN(t.capSol)!==null&&safeN(solUsd)!==null&&solUsd>0?t.capSol*solUsd:null;
 const inZone=capUsd!==null&&capUsd>=rules.entryMinUsd&&capUsd<=rules.entryMaxUsd;
 const creator=typeof t.creator==='string'?t.creator:'';
 const creatorSales=trades.filter(x=>creator&&x.wallet===creator&&x.side==='sell');
 const lastCreatorSell=creatorSales.at(-1)?.at??null;
 const postCreatorSell=lastCreatorSell===null?[]:trades.filter(x=>x.side==='buy'&&x.at>lastCreatorSell&&x.wallet!==creator);
 const early=trades.filter(x=>x.side==='buy'&&x.wallet&&x.wallet!==creator&&x.at<=t.launched+5000);
 const earlyWallets=new Set(early.map(x=>x.wallet));
 const earlyVol=total(early,'sol'),earlyAllVol=total(trades.filter(x=>x.side==='buy'&&x.at<=t.launched+5000),'sol');
 const last=trades.at(-1)||null;
 const recent=last?now-last.at:null;
 const peak=safeN(t.peakCapSol),current=safeN(t.capSol);
 const drop=peak&&current!==null?Math.max(0,(peak-current)/peak):null;
 const collapse=drop!==null&&drop>=rules.rugDropPct&&m15.sells>=3&&m15.sellSol!==null&&m15.sellSol>=0.5&&
  (m15.buySol===null||m15.sellSol>=m15.buySol*1.8);
 const enoughLiquidityFlow=m15.buySol!==null&&m15.sellSol!==null&&
  m15.buySol>=rules.minBuySol&&m15.buySol>m15.sellSol;
 const sustained=m15.buys>=4&&m15.buyers>=rules.minUniqueBuyers&&
  m15.buyShare!==null&&m15.buyShare>=rules.minBuyShare&&enoughLiquidityFlow;
 const fast=m5.buys>=1&&m5.buySol!==null&&m5.sellSol!==null&&m5.buySol>=m5.sellSol&&recent!==null&&recent<=4500;
 const creatorAbsorbed=lastCreatorSell===null||
  (postCreatorSell.filter(x=>x.sol!==null).reduce((sum,x)=>sum+x.sol,0)>=0.15 &&
   new Set(postCreatorSell.map(x=>x.wallet).filter(Boolean)).size>=2 &&
   (drop===null||drop<0.25));
 const qualified=inZone&&sustained&&fast&&creatorAbsorbed&&!collapse;
 const observedSampleMs=t.startedTrackingAt===null||t.startedTrackingAt===undefined?0:now-t.startedTrackingAt;
 const warnings=[];
 if(creatorSales.length)warnings.push('Creator wallet sold; evaluate post-sale buyer absorption');
 if(earlyWallets.size>=4)warnings.push('Multiple early buyers; shared ownership is unverified');
 if(t.startedTrackingAt!==null&&t.startedTrackingAt!==undefined&&t.startedTrackingAt>t.launched+5000)
  warnings.push('Initial five-second buyer cohort was missed before subscription confirmation');
 if(!creator)warnings.push('Creator wallet identity missing');
 if(capUsd===null)warnings.push('USD FDV unavailable; entry zone cannot be verified');
 if(!t.tracking&&t.startedTrackingAt!==null&&t.startedTrackingAt!==undefined)warnings.push('Trade observation interrupted; coverage is incomplete');
 if(m15.partial)warnings.push('Some trade amounts missing; SOL volume may be understated');
 // Strength is descriptive, not a probability of profit.
 const strength=normalize(Math.round(
  Math.min(25,m15.buys*3)+Math.min(25,m15.buyers*6)+
  Math.min(25,Math.max(0,(m15.buySol??0)-(m15.sellSol??0))*24)+
  Math.min(15,(m15.buyShare??0)*15)+(m5.buys>0?10:0)),0,100);
 let stage=t.stage||'QUEUED',reason=t.decisionReason||'New launch: waiting for initial trade sample';
 if((stage==='REJECTED'||stage==='EXPIRED')&&!pinned){
  return {stage,reason,strength,capUsd,inZone,qualified:false,warnings,
   creator:{wallet:creator||null,sells:creatorSales.length,sellSol:total(creatorSales,'sol'),
    initialBuySol:t.creatorInitialBuySol??null,absorbed:creatorAbsorbed,postSaleBuyers:new Set(postCreatorSell.map(x=>x.wallet).filter(Boolean)).size},
   early:{wallets:earlyWallets.size,buySol:earlyVol,shareOfObservedEarlyBuySol:earlyAllVol>0?earlyVol/earlyAllVol:null,linkedOwnerConfirmed:false,coverage:'partial'},
   dropPct:drop,flow:{'5s':m5,'15s':m15,'30s':m30}};
 }
 if(pinned){
  stage='ENTRY_WATCH';
  reason=collapse?
   'RISK ALERT: severe observed valuation decline and selling; remains pinned until manually dismissed':
   qualified?'Entry criteria currently active; long-term subscription pinned until dismissal':
   'Entry signal no longer active; long-term subscription remains pinned until dismissed';
 }else if(collapse){
  stage='REJECTED';reason='Rug-like collapse suspected: >=40% observed FDV drop plus heavy selling (not proof of fraud)';
 }else if(t.startedTrackingAt!==null&&t.startedTrackingAt!==undefined&&t.tracking){
  if(qualified){stage='ENTRY_WATCH';reason='In $9K–$10K zone with sustained buying from distinct wallets and positive SOL flow';}
  else if(observedSampleMs>=rules.entryMs){stage='EXPIRED';reason='Maximum entry-watch age reached';}
  else if(observedSampleMs>=rules.monitorMs&&t.stage!=='ENTRY_WATCH'){stage='EXPIRED';reason='Monitoring window completed';}
  else if(observedSampleMs>=rules.minSampleMs&&recent!==null&&recent>=rules.staleMs){
   stage='EXPIRED';reason='Trade flow went stale';}
  else if(observedSampleMs>=rules.maxSampleMs&&!sustained&&m15.buyers<2){
   stage='EXPIRED';reason='Weak buyer participation after initial sample';}
  else if(sustained){stage='MONITORING';reason=creatorSales.length?'Buying pressure continues despite observed direct creator sale':'Multiple distinct wallets and positive observed trade flow';}
  else{stage='SAMPLING';reason=creatorSales.length?'Developer sale observed; waiting to measure buyer absorption':'Sampling volume and independent buyers';}
 }else if(stage==='NEW'){stage='QUEUED';reason='Waiting for available subscription capacity'}
 if(!pinned&&stage==='ENTRY_WATCH'&&!qualified){stage='MONITORING';reason='Entry conditions weakened; subscription continues for risk review'}
 return {stage,reason,strength,capUsd,inZone,qualified:stage==='ENTRY_WATCH'&&qualified,warnings,
  creator:{wallet:creator||null,sells:creatorSales.length,sellSol:total(creatorSales,'sol'),
   initialBuySol:t.creatorInitialBuySol??null,absorbed:creatorAbsorbed,postSaleBuyers:new Set(postCreatorSell.map(x=>x.wallet).filter(Boolean)).size},
  early:{wallets:earlyWallets.size,buySol:earlyVol,shareOfObservedEarlyBuySol:earlyAllVol>0?earlyVol/earlyAllVol:null,linkedOwnerConfirmed:false,coverage:'partial'},
  dropPct:drop,flow:{'5s':m5,'15s':m15,'30s':m30}};
}
export function subscriptionPriority(t,solUsd=null,rules=DEFAULT_RULES,now=Date.now()){
 if(t.entryDismissed)return -Infinity;
 if(Number.isFinite(t.entryPinnedAt))return 100000+(t.tracking?500:0);
 if(['REJECTED','EXPIRED'].includes(t.stage))return -Infinity;
 const usd=typeof t.capSol==='number'&&typeof solUsd==='number'?t.capSol*solUsd:null;
 // Very high FDV launches are outside this experimental early-entry strategy.
 if(usd!==null&&usd>rules.screenMaxUsd&&t.stage==='QUEUED')return -Infinity;
 const zone=usd===null?120:usd>=rules.entryMinUsd&&usd<=rules.entryMaxUsd?700:usd<rules.entryMinUsd?450:180;
 const tier=t.stage==='ENTRY_WATCH'?3500:t.stage==='MONITORING'?2500:t.stage==='SAMPLING'?1700:1000;
 const active=t.tracking?250:0;
 const age=Math.max(0,now-t.launched);
 return tier+zone+active+Math.max(0,250-age/1000);
}
export function chooseSubscriptions(tokens,capacity,solUsd=null,rules=DEFAULT_RULES,now=Date.now()){
 return [...tokens].map(t=>({t,priority:subscriptionPriority(t,solUsd,rules,now)}))
  .filter(x=>Number.isFinite(x.priority)).sort((a,b)=>b.priority-a.priority)
  .slice(0,Math.max(0,capacity)).map(x=>x.t.mint);
}
