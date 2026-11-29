// Deterministic research heuristics. An Entry is a watchlist pin, never a buy order.
import {rollup} from './market.mjs';

export const DEFAULT_RULES=Object.freeze({
 entryMinUsd:9000,entryMaxUsd:10000,
 earlyMinUsd:6000,breakoutMaxUsd:25000,absorptionMaxUsd:18000,
 screenMaxUsd:40000,discoveryReserve:3,
 highCapResearchEnabled:false,highCapResearchSlots:0,
 minSampleMs:6500,maxSampleMs:27000,staleMs:18000,
 monitorMs:180000,entryMs:300000,minBuySol:0.35,
 minUniqueBuyers:3,minBuyShare:0.57,rugDropPct:0.4
});
const numeric=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const sum=(arr,key)=>arr.reduce((n,x)=>n+(numeric(x[key])??0),0);
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const earlyBuyers=trades=>trades.filter(t=>t.side==='buy'&&t.wallet);

export function analyzeToken(t,now=Date.now(),solUsd=null,rules=DEFAULT_RULES){
 const pinned=Number.isFinite(t.entryPinnedAt)&&!t.entryDismissed;
 const trades=t.trades||[],m5=rollup(trades,5000,now),m15=rollup(trades,15000,now),m30=rollup(trades,30000,now);
 const cap=numeric(t.capSol),rate=numeric(solUsd);
 const capUsd=cap!==null&&rate!==null&&rate>0?cap*rate:null;
 const inZone=capUsd!==null&&capUsd>=rules.entryMinUsd&&capUsd<=rules.entryMaxUsd;
 const creator=typeof t.creator==='string'?t.creator:'';
 const creatorSales=trades.filter(x=>creator&&x.wallet===creator&&x.side==='sell');
 const lastCreatorSell=creatorSales.at(-1)??null;
 const postCreatorSell=lastCreatorSell===null?[]:earlyBuyers(trades.filter(x=>x.at>lastCreatorSell.at&&x.wallet!==creator));
 const postSaleBuySol=sum(postCreatorSell,'sol');
 const postSaleBuyerCount=new Set(postCreatorSell.map(x=>x.wallet)).size;
 const early=trades.filter(x=>x.side==='buy'&&x.wallet&&x.wallet!==creator&&x.at<=t.launched+5000);
 const earlyWallets=new Set(early.map(x=>x.wallet));
 const earlyAll=trades.filter(x=>x.side==='buy'&&x.at<=t.launched+5000);
 const last=trades.at(-1)??null,ageLastTrade=last?now-last.at:null;
 const peak=numeric(t.peakCapSol);
 const drop=peak&&cap!==null?Math.max(0,(peak-cap)/peak):null;
 const collapse=drop!==null&&drop>=rules.rugDropPct&&m15.sells>=3&&
  m15.sellSol!==null&&m15.sellSol>=0.5&&
  (m15.buySol===null||m15.sellSol>=m15.buySol*1.8);
 const sustained=m15.buys>=4&&m15.buyers>=rules.minUniqueBuyers&&
  m15.buyShare!==null&&m15.buyShare>=rules.minBuyShare&&
  m15.buySol!==null&&m15.sellSol!==null&&
  m15.buySol>=rules.minBuySol&&m15.buySol>m15.sellSol;
 const fast=m5.buys>=1&&m5.buySol!==null&&m5.sellSol!==null&&
  m5.buySol>=m5.sellSol&&ageLastTrade!==null&&ageLastTrade<=4500;
 const creatorAbsorbed=!lastCreatorSell||
  (postSaleBuySol>=0.15&&postSaleBuyerCount>=2&&(drop===null||drop<0.25));
 const hasFlow=sustained&&fast&&!collapse&&creatorAbsorbed;
 const recentLaunch=now-t.launched<=60000;
 const observedCaps=trades.map(x=>numeric(x.capSol)).filter(x=>x!==null);
 const baselineSol=numeric(t.initialCapSol)??observedCaps[0]??null;
 const baselineUsd=baselineSol!==null&&rate!==null&&rate>0?baselineSol*rate:null;
 // A breakout requires an observed lower valuation before the jump, not just a high current FDV.
 const movedUp=baselineUsd!==null&&capUsd!==null&&baselineUsd>0&&
  (capUsd-baselineUsd)/baselineUsd>=0.08;
 const crossedPreferred=baselineUsd!==null&&baselineUsd<=rules.entryMaxUsd&&
  capUsd!==null&&capUsd>rules.entryMaxUsd;
 const afterSaleCaps=lastCreatorSell?trades.filter(x=>x.at>=lastCreatorSell.at)
  .map(x=>numeric(x.capSol)).filter(x=>x!==null):[];
 const lowAfterSale=afterSaleCaps.length?Math.min(...afterSaleCaps):null;
 const recovered=lowAfterSale&&cap!==null&&(cap-lowAfterSale)/lowAfterSale>=0.03;
 let setupType=null;
 if(hasFlow&&capUsd!==null){
  if(lastCreatorSell&&recovered&&capUsd>=rules.earlyMinUsd&&capUsd<=rules.absorptionMaxUsd)
   setupType='SELL_ABSORPTION';
  else if(capUsd>=rules.earlyMinUsd&&capUsd<=rules.entryMaxUsd)
   setupType='EARLY_ACCUMULATION';
  else if(recentLaunch&&crossedPreferred&&movedUp&&capUsd<=rules.breakoutMaxUsd)
   setupType='MOMENTUM_BREAKOUT';
 }
 // Focus run: no new First Alert alerts outside the 4K–5.5K band.
 // Existing already-pinned entries retain their recorded signals.
 if(rules.focusMode&&(capUsd===null||capUsd<rules.entryMinUsd||
  capUsd>rules.entryMaxUsd))setupType=null;
 const qualified=setupType!==null;
 const setupLabel={EARLY_ACCUMULATION:'early accumulation',
  MOMENTUM_BREAKOUT:'momentum breakout',SELL_ABSORPTION:'sell absorption/recovery'};
 const observedSampleMs=t.startedTrackingAt==null?0:now-t.startedTrackingAt;
 const warnings=[];
 if(creatorSales.length)warnings.push('Creator wallet sold; verify continued demand and other early wallets');
 if(earlyWallets.size>=4)warnings.push('Multiple early buyers; shared ownership remains unverified');
 if(t.startedTrackingAt!=null&&t.startedTrackingAt>t.launched+5000)
  warnings.push('First five seconds missed before subscription confirmation');
 if(!creator)warnings.push('Creator wallet unknown');
 if(capUsd===null)warnings.push('USD FDV unavailable; cannot verify entry valuations');
 if(!t.tracking&&t.startedTrackingAt!=null)warnings.push('Trade stream interrupted; observation coverage has gaps');
 if(m15.partial)warnings.push('Missing trade amounts; observed SOL flow may be understated');
 if(pinned&&collapse)warnings.push('Severe selling and valuation collapse observed; pin remains until manually dismissed');
 const strength=clamp(Math.round(
  Math.min(25,m15.buys*3)+Math.min(25,m15.buyers*6)+
  Math.min(25,Math.max(0,(m15.buySol??0)-(m15.sellSol??0))*24)+
  Math.min(15,(m15.buyShare??0)*15)+(m5.buys>0?10:0)),0,100);
 let stage=t.stage||'QUEUED',reason=t.decisionReason||'Queued for first live trade sample';
 if(pinned){
  stage='ENTRY_WATCH';
  reason=collapse?'RISK ALERT: strong selling and valuation decline; pinned until manually dismissed':
   qualified?'Setup active: '+setupLabel[setupType]+' · pinned until dismissal':
   'Original entry pinned; current setup no longer qualifies';
 }else if(stage==='REJECTED'||stage==='EXPIRED'){
  // Terminal states cannot be reactivated by a historical late arriving event.
 }else if(collapse){
  stage='REJECTED';reason='Rug-like collapse suspected: observed >=40% FDV fall and heavy sales (not proof of fraud)';
 }else if(t.startedTrackingAt!=null&&t.tracking){
  if(qualified){
   stage='ENTRY_WATCH';reason='Qualified '+setupLabel[setupType]+' with distinct buyers and positive observed SOL flow';
  }else if(observedSampleMs>=rules.entryMs){
   stage='EXPIRED';reason='Monitoring time budget ended without a qualifying setup';
  }else if(observedSampleMs>=rules.monitorMs){
   stage='EXPIRED';reason='Monitoring window ended; no qualifying entry';
  }else if(observedSampleMs>=rules.minSampleMs&&ageLastTrade!==null&&ageLastTrade>=rules.staleMs){
   stage='EXPIRED';reason='Recent trade flow went stale';
  }else if(observedSampleMs>=rules.maxSampleMs&&!sustained&&m15.buyers<2){
   stage='EXPIRED';reason='Insufficient distinct buyer participation';
  }else if(sustained){
   stage='MONITORING';reason='Positive observed buying; testing entry pattern and valuation';
  }else{
   stage='SAMPLING';reason=creatorSales.length?
    'Creator sale seen; measuring subsequent buyer response':'Sampling trade volume and buyer breadth';
  }
 }else if(stage==='NEW'){
  stage='QUEUED';reason='Waiting for initial subscription capacity';
 }
 const result={
  stage,reason,qualified:qualified&&!['EXPIRED','REJECTED'].includes(stage),
  setupType,originalSetupType:t.firstSignal?.setupType||null,
  strength,capUsd,inZone,baselineUsd,observedSampleMs,dropPct:drop,warnings,
  creator:{wallet:creator||null,sells:creatorSales.length,sellSol:sum(creatorSales,'sol'),
   initialBuySol:t.creatorInitialBuySol??null,absorbed:creatorAbsorbed,
   postSaleBuyers:postSaleBuyerCount,postSaleBuySol},
  early:{wallets:earlyWallets.size,buySol:sum(early,'sol'),
   shareOfObservedEarlyBuySol:sum(earlyAll,'sol')>0?sum(early,'sol')/sum(earlyAll,'sol'):null,
   linkedOwnerConfirmed:false,coverage:'partial'},
  flow:{'5s':m5,'15s':m15,'30s':m30}
 };
 return result;
}

export function subscriptionPriority(t,solUsd=null,rules=DEFAULT_RULES,now=Date.now()){
 if(t.entryDismissed)return -Infinity;
 if(['OPEN','PENDING_ENTRY'].includes(t.selectiveV21Status))return 108000+(t.tracking?500:0);
 if(t.selectiveV21Status==='WATCHING')return 75000+(t.tracking?500:0);
 if(['OPEN','PENDING_ENTRY'].includes(t.selectiveFirstAlertStatus))return 106000+(t.tracking?500:0);
 if(rules.focusMode){
  if(['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus))return 105000+(t.tracking?500:0);
  if(['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus))return 104000+(t.tracking?500:0);
  if(t.runnerHoldStatus==='OPEN')return 103000+(t.tracking?500:0);
 }else{
  if(['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus))return 105000+(t.tracking?500:0);
  if(['OPEN','PENDING_ENTRY'].includes(t.paperStatus)||
   ['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus)||
   t.shadowStatus==='OPEN')return 104000+(t.tracking?500:0);
  if(['OPEN','PENDING_ENTRY'].includes(t.firstRunnerStatus))return 103000+(t.tracking?500:0);
  if(t.runnerHoldStatus==='OPEN')return 102000+(t.tracking?500:0);
 }
 const capUsd=numeric(t.capSol)!==null&&numeric(solUsd)!==null?t.capSol*solUsd:null;
 if(Number.isFinite(t.entryPinnedAt)){
  // Out-of-band legacy pins stay in the audit UI but cannot reserve a
  // focused live stream unless one of the active strategies still needs it.
  if(rules.focusMode&&capUsd!==null&&
   (capUsd<rules.entryMinUsd||capUsd>rules.entryMaxUsd))return -Infinity;
  return 100000+(t.tracking?500:0);
 }
 if(!rules.focusMode&&t.paperStatus==='PENDING_ENTRY')return 95000+(t.tracking?500:0);
 // DR.1 optional research observations only. No First Alert qualification,
 // entry pin, funded exposure or protected-position priority is modified.
 if(rules.highCapResearchEnabled&&t.dipResearchEligible===true)
  return 5900+(t.tracking?180:0);
 if(['REJECTED','EXPIRED'].includes(t.stage))return -Infinity;
 if(capUsd!==null&&capUsd>rules.screenMaxUsd&&t.stage==='QUEUED')return -Infinity;
 const age=Math.max(0,now-t.launched);
 const close=capUsd===null?150:rules.focusMode?
  capUsd>=rules.entryMinUsd&&capUsd<=rules.entryMaxUsd?1150:
   capUsd<rules.entryMinUsd?600:120:
  capUsd>=rules.earlyMinUsd&&capUsd<=rules.breakoutMaxUsd?600:capUsd<rules.earlyMinUsd?300:100;
 const samplingHold=t.stage==='SAMPLING'&&t.tracking&&
  t.startedTrackingAt!=null&&now-t.startedTrackingAt<rules.minSampleMs;
 const tier=samplingHold?9000:
  t.stage==='QUEUED'&&age<20000?8200:
  t.stage==='ENTRY_WATCH'?7200:
  t.stage==='MONITORING'?6200:
  t.stage==='SAMPLING'?5400:3300;
 return tier+close+(t.tracking?180:0)+Math.max(0,200-age/1000);
}
// Preserve legacy scheduler testability without allowing archived strategies
// to take live subscription slots in the default focused mode.
export function requiresTradeCoverage(t,focused=false){
 return !t.entryDismissed&&(
  ['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus)||
  ['OPEN','PENDING_ENTRY'].includes(t.selectiveFirstAlertStatus)||
  ['WATCHING','PENDING_ENTRY','OPEN'].includes(t.selectiveV21Status)||
  t.runnerHoldStatus==='OPEN'||
  ['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus)||
  (!focused&&(
   ['OPEN','PENDING_ENTRY'].includes(t.paperStatus)||
   t.shadowStatus==='OPEN'||
   ['OPEN','PENDING_ENTRY'].includes(t.firstRunnerStatus)))
 );
}
export function chooseSubscriptionPlan(tokens,capacity,solUsd=null,rules=DEFAULT_RULES,now=Date.now(),discoveryReserve=rules.discoveryReserve){
 const slots=clamp(Math.floor(Number(capacity)||0),0,1000);
 const requestedReserve=clamp(Math.floor(Number(discoveryReserve)||0),0,slots);
 const eligible=tokens.filter(t=>t&&!t.entryDismissed&&
  Number.isFinite(subscriptionPriority(t,solUsd,rules,now)));
 const mandatory=eligible.filter(t=>requiresTradeCoverage(t,!!rules.focusMode))
  .sort((a,b)=>{
   // Protect OPEN positions with existing exposure before pending purchases
   // if provider capacity cannot cover all critical streams.
   const open=t=>Number(t.firstAlertStatus==='OPEN'||
   t.selectiveFirstAlertStatus==='OPEN'||
    t.selectiveV21Status==='OPEN'||
    t.runnerHoldStatus==='OPEN'||t.earlyCapStatus==='OPEN'||
    (!rules.focusMode&&(t.paperStatus==='OPEN'||t.shadowStatus==='OPEN'||
     t.firstRunnerStatus==='OPEN')));
   return open(b)-open(a)||Number(b.tracking)-Number(a.tracking)||
    (a.entryPinnedAt??a.launched??0)-(b.entryPinnedAt??b.launched??0)||
    a.mint.localeCompare(b.mint);
  });
 const selectedMandatory=mandatory.slice(0,slots);
 const chosen=new Set(selectedMandatory.map(t=>t.mint));
 // Recently created samples get discovery priority for their initial data,
 // rather than automatically losing it as soon as an ACK arrives.
 const candidates=eligible.filter(t=>!chosen.has(t.mint)&&!requiresTradeCoverage(t,!!rules.focusMode));
 const fresh=candidates.filter(t=>
  (t.stage==='QUEUED'&&now-t.launched<=30000&&now>=t.launched)||
  (['SAMPLING','MONITORING'].includes(t.stage)&&t.startedTrackingAt!=null&&
   now-t.startedTrackingAt<Math.min(15000,rules.maxSampleMs)&&
   now-t.launched<=45000&&now>=t.launched))
  .sort((a,b)=>{
   const aInitial=a.stage==='QUEUED'?1:0,bInitial=b.stage==='QUEUED'?1:0;
   return bInitial-aInitial||Number(b.tracking)-Number(a.tracking)||
    b.launched-a.launched||a.mint.localeCompare(b.mint);
  });
 const room=Math.max(0,slots-selectedMandatory.length);
 // Preserve one Entries pin when it is the only useful monitor and there
 // are no mandatory paper exposures. With multiple slots, still reserve
 // the requested discovery sample capacity.
 const optionalPinExists=mandatory.length===0&&eligible.some(t=>
  Number.isFinite(t.entryPinnedAt));
 const discoveryRoom=Math.max(0,room-(optionalPinExists?1:0));
 const freshSelected=fresh.slice(0,Math.min(requestedReserve,discoveryRoom));
 for(const t of freshSelected)chosen.add(t.mint);
 // Aged pinned Entries remain visible in the watchlist but are soft
 // monitoring priorities. They must not occupy all discovery capacity.
 const highCapQuota=rules.highCapResearchEnabled?
  clamp(Math.floor(Number(rules.highCapResearchSlots)||0),0,slots):0;
 // Mandatory positions, fresh-launch reserves and the existing soft pinned
 // headroom all outrank DR.1. The monitor is strictly optional within the
 // EXISTING MAX_TRACKED_TOKENS budget and cannot create new subscriptions.
 const researchRoom=Math.max(0,room-freshSelected.length-(optionalPinExists?1:0));
 const researchCandidates=candidates.filter(t=>!chosen.has(t.mint)&&
  t.dipResearchEligible===true&&rules.highCapResearchEnabled);
 researchCandidates.sort((a,b)=>Number(b.tracking)-Number(a.tracking)||
  (b.dipResearchLastCoveredAt??0)-(a.dipResearchLastCoveredAt??0)||
  a.mint.localeCompare(b.mint));
 const researchSelected=researchCandidates.slice(0,
  Math.min(highCapQuota,researchRoom));
 for(const t of researchSelected)chosen.add(t.mint);
 // Once the DR.1 budget is exhausted, a research-only candidate must not
 // sneak back through the regular optional lane solely because its stage
 // was REJECTED/EXPIRED or otherwise ineligible before DR.1.
 const highCapExclusive=t=>t.dipResearchEligible===true&&
  (['REJECTED','EXPIRED'].includes(t.stage)||
   (t.stage==='QUEUED'&&numeric(t.capSol)!==null&&
    numeric(solUsd)!==null&&t.capSol*solUsd>rules.screenMaxUsd));
 const remaining=candidates.filter(t=>!chosen.has(t.mint)&&
  !(rules.highCapResearchEnabled&&highCapExclusive(t)));
 const rank=t=>{
  const priority=subscriptionPriority(t,solUsd,rules,now);
  if(!Number.isFinite(t.entryPinnedAt))return priority;
  const age=now-t.entryPinnedAt;
  // During active discovery, pin importance decays after two minutes.
  // An OPEN/pending position NEVER reaches this optional-pin lane.
  return age>=120000?8500+(t.tracking?150:0):100000+(t.tracking?500:0);
 };
 remaining.sort((a,b)=>rank(b)-rank(a)||
  (Number.isFinite(a.entryPinnedAt)&&Number.isFinite(b.entryPinnedAt)?
   a.entryPinnedAt-b.entryPinnedAt:0)||
  Number(b.tracking)-Number(a.tracking)||
  b.launched-a.launched||a.mint.localeCompare(b.mint));
 const selected=[...selectedMandatory,...freshSelected,...researchSelected,
  ...remaining.slice(0,Math.max(0,room-freshSelected.length-researchSelected.length))];
 const selectedSet=new Set(selected.map(t=>t.mint));
 const pinned=eligible.filter(t=>Number.isFinite(t.entryPinnedAt));
 const regular=eligible.filter(t=>!Number.isFinite(t.entryPinnedAt)&&!requiresTradeCoverage(t));
 const selectedFreshCount=fresh.filter(t=>selectedSet.has(t.mint)).length;
 return {
  mints:selected.map(t=>t.mint),capacity:slots,
  reserveRequested:Number(discoveryReserve)||0,
  reservedForFreshLaunches:freshSelected.length,
  pinnedTotal:pinned.length,
  pinnedActive:pinned.filter(t=>selectedSet.has(t.mint)).length,
  pinnedWaiting:pinned.filter(t=>!selectedSet.has(t.mint)).map(t=>t.mint),
  discoveryActive:regular.filter(t=>selectedSet.has(t.mint)).length,
  highCapResearch:{enabled:!!rules.highCapResearchEnabled,slots:highCapQuota,
   observedEligible:researchCandidates.length,
   selected:researchSelected.length,
   selectedMints:researchSelected.map(t=>t.mint),
   waiting:researchCandidates.length-researchSelected.length,
   note:'Optional 15K–100K+ research; never outranks open paper positions, fresh reserve, or changes First Alert.'},
  discoveryWaiting:regular.filter(t=>!selectedSet.has(t.mint)).length,
  freshnessWaiting:fresh.length-selectedFreshCount,
  protectedTotal:mandatory.length,
  protectedSelected:selectedMandatory.length,
  protectedWaiting:mandatory.slice(slots).map(t=>t.mint),
  agedPinnedWaiting:pinned.filter(t=>!selectedSet.has(t.mint)&&
   Number.isFinite(t.entryPinnedAt)&&now-t.entryPinnedAt>=120000).length,
  protectedConflict:mandatory.length>slots,
  capacityConflict:mandatory.length>slots||pinned.some(t=>!selectedSet.has(t.mint)),
  note:mandatory.length>slots?
   'Mandatory open/pending monitoring exceeds total slots; some protections are unavailable. Discovery cannot fix provider capacity.':
   'Open and pending positions outrank all sampling. Fresh discovery reserve precedes optional long-lived pins.'
 };
}
export function chooseSubscriptions(tokens,capacity,solUsd=null,rules=DEFAULT_RULES,now=Date.now()){
 return chooseSubscriptionPlan(tokens,capacity,solUsd,rules,now).mints;
}
