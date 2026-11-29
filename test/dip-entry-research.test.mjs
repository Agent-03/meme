import test from 'node:test';
import assert from 'node:assert/strict';
import {DipEntryResearchEngine,screenRiskAsOf,DIP_ENTRY_MODELS,
 DEFAULT_DIP_ENTRY_RULES} from '../dip-entry-research.mjs';
import {DipStructureEngine} from '../dip-structure.mjs';

const T=1800000000000;
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const WALLETS=['WalletA','WalletB','WalletC','WalletD'];
const prices=[10000,12000,13500,15000,18000,20000,
 18500,17000,15500,14500,14200,14300,14700,15100,
 15500,15800,16000,16500,16600,17000,20500];
const risk=(at,kind='HIGH_RISK')=>({
 researchOnly:true,at,riskStatus:kind,
 riskFlags:kind==='HIGH_RISK'?['MINT_AUTHORITY_ACTIVE']:[],
 cautions:kind==='CAUTION'?['TOP_TOKEN_ACCOUNT_CONCENTRATION_HIGH']:[],
 unknowns:['EXECUTABLE_SELL_ROUTE_UNVERIFIED',
  'RELATED_WALLET_OWNERSHIP_UNVERIFIED'],
 entryApproved:false,exitVerified:false
});
function fixture({
 values=prices,riskAt=i=>risk(T+i*240),
 walletAt=i=>WALLETS[i%4],sideAt=i=>i>=7&&i<=10?'sell':'buy',
 mutate=()=>({}),rules={}
}={}){
 const structure=new DipStructureEngine(),research=new DipEntryResearchEngine(rules);
 const receipts=[];
 values.forEach((price,i)=>{
  const at=T+i*240,side=sideAt(i),wallet=walletAt(i);
  const extra=mutate(i)||{};
  const s=structure.observe({mint:MINT,at,fdvUsd:price,
   sourceSegment:1,sequence:i+1,sourceAccepted:true,
   coverageStatus:'CONFIRMED',feedHealthy:true,side,
   sol:1,wallet,risk:riskAt(i)});
  const r=research.observe({mint:MINT,at,fdvUsd:price,
   sourceSegment:1,sequence:i+1,sourceAccepted:s.accepted,
   feedHealthy:true,side,wallet,structureRecord:structure.records.get(MINT),
   structureEvents:s.events,risk:riskAt(i),...extra});
  receipts.push({at,structure:s,research:r});
 });
 return {structure,research,receipts};
}
test('three models appear only after DR3 causal reclaim; never same-trade retest or fill',()=>{
 const {research,receipts}=fixture({values:prices.slice(0,15)});
 const g=[...research.groups.values()][0];
 assert.ok(g);
 assert.equal(g.at,T+14*240);
 assert.equal(g.status,'ACTIVE');
 assert.equal(g.structuralScreen,'WITHIN_EXPERIMENT');
 assert.equal(g.models.FLOW_RECLAIM.status,'OBSERVED');
 assert.equal(g.models.RETEST_BOUNCE.status,'WAITING');
 assert.equal(g.models.CONTINUATION_BREAK.status,'WAITING');
 assert.equal(research.observedModels.FLOW_RECLAIM,1);
 assert.equal(research.observedModels.RETEST_BOUNCE,0);
 assert.equal(research.observedModels.CONTINUATION_BREAK,0);
 const events=receipts.at(-1).research.events;
 assert.ok(events.some(x=>x.type==='dip_entry_research_proposed'));
 assert.ok(events.some(x=>x.type==='dip_entry_model_observed'&&x.model==='FLOW_RECLAIM'));
 assert.ok(events.every(x=>x.paperEntry===false&&
  x.entryApproved===false&&x.action==='OBSERVE_ONLY'));
});
test('DR4 later covered retest and continuation are separate deterministic cohorts',()=>{
 const {research,structure}=fixture();
 assert.equal(structure.totalReclaims,1);
 const group=[...research.groups.values()][0];
 assert.equal(group.status,'COMPLETED');
 for(const name of DIP_ENTRY_MODELS){
  assert.equal(group.models[name].status,'OBSERVED');
  assert.ok(group.models[name].observedAt>=group.at);
 }
 assert.equal(group.models.RETEST_BOUNCE.touchAt,T+15*240);
 assert.equal(group.models.RETEST_BOUNCE.observedAt,T+17*240);
 assert.equal(group.models.CONTINUATION_BREAK.observedAt,T+17*240);
 assert.ok(group.models.RETEST_BOUNCE.observedAt>group.models.RETEST_BOUNCE.touchAt);
 assert.ok(group.models.CONTINUATION_BREAK.observedAt>group.at);
 assert.deepEqual(research.observedModels,{
  FLOW_RECLAIM:1,RETEST_BOUNCE:1,CONTINUATION_BREAK:1
 });
 assert.equal(research.proposals,1);
 assert.equal(research.qualifiedStructure,1);
 assert.equal(research.summary({now:T+6000}).counts.currentActive,0);
 assert.equal(research.summary({now:T+6000}).realOrdersEnabled,false);
 assert.equal(research.summary({now:T+6000}).paperEntriesEnabled,false);
});
test('critical rug hazard remains frozen but never erases descriptive research observations',()=>{
 const a=fixture();
 const group=[...a.research.groups.values()][0];
 assert.equal(group.riskAtReclaim.classification,'CRITICAL_FLAGS_OBSERVED');
 assert.ok(group.riskAtReclaim.riskFlags.includes('MINT_AUTHORITY_ACTIVE'));
 assert.equal(group.riskAtReclaim.entryApproved,false);
 assert.equal(group.riskAtReclaim.executableExitVerified,false);
 assert.equal(a.research.hazardousAtReclaim,1);
 const event=a.research.events.find(x=>x.type==='dip_entry_model_observed'&&
  x.model==='CONTINUATION_BREAK');
 assert.equal(event.riskAtObservation.classification,'CRITICAL_FLAGS_OBSERVED');
 assert.equal(event.controlsTrading,false);
});
test('missing/future risk cannot be backfilled as historical safety',()=>{
 const absent=screenRiskAsOf(null,T);
 assert.equal(absent.classification,'UNVERIFIED');
 assert.equal(absent.entryApproved,false);
 assert.ok(absent.unknowns.includes('NO_CAUSAL_RISK_EVIDENCE'));
 const future=screenRiskAsOf(risk(T+1,'NO_CRITICAL_FLAGS_OBSERVED'),T);
 assert.equal(future.classification,'UNVERIFIED');
 const malformedHigh=screenRiskAsOf({
  ...risk(T,'HIGH_RISK'),riskFlags:[]
 },T);
 assert.equal(malformedHigh.classification,'CRITICAL_FLAGS_OBSERVED',
  'High-risk source status must never be represented as clear due to missing flag array');
 const good=screenRiskAsOf(risk(T,'NO_CRITICAL_FLAGS_OBSERVED'),T);
 assert.equal(good.classification,'INCOMPLETE_RISK_CONTEXT');
 assert.equal(good.noCurrentCriticalFlagsEstablished,true);
 assert.equal(good.entryApproved,false);
 const r=fixture({riskAt:()=>null}).research;
 assert.equal(r.missingRiskAtReclaim,1);
 assert.equal([...r.groups.values()][0].riskAtReclaim.classification,'UNVERIFIED');
});
test('distinct observed buyers are required for both retest and continuation models',()=>{
 const {research}=fixture({walletAt:i=>
  i<=14?WALLETS[i%4]:'OneWallet'});
 const group=[...research.groups.values()][0];
 assert.equal(group.models.FLOW_RECLAIM.status,'OBSERVED');
 assert.notEqual(group.models.RETEST_BOUNCE.status,'OBSERVED');
 assert.notEqual(group.models.CONTINUATION_BREAK.status,'OBSERVED');
 assert.equal(research.observedModels.RETEST_BOUNCE,0);
 assert.equal(research.observedModels.CONTINUATION_BREAK,0);
});
test('out-of-range depth is screened, not promoted into an entry observation',()=>{
 const altered=prices.slice(0,18);
 altered[10]=13400; // 33% decline from the observed 20K high
 altered[11]=13700;altered[12]=14100;
 altered[13]=14500;altered[14]=14800;
 altered[15]=15200;altered[16]=15500;altered[17]=16000;
 const {research}=fixture({values:altered});
 const group=[...research.groups.values()][0];
 assert.ok(group);
 assert.equal(group.structuralScreen,'OUTSIDE_EXPERIMENT');
 assert.equal(group.status,'SCREENED_OUT');
 assert.ok(group.structuralReasons.includes('DIP_DEPTH_OUT_OF_RESEARCH_RANGE'));
 assert.equal(research.observedModels.FLOW_RECLAIM,0);
 assert.equal(research.qualifiedStructure,0);
});
test('new low after a reclaim closes the candidate without a fabricated continuation',()=>{
 const a=fixture({values:prices.slice(0,16)});
 assert.equal([...a.research.groups.values()][0].status,'ACTIVE');
 const i=16,at=T+i*240,price=13000,side='sell',wallet=WALLETS[i%4];
 const s=a.structure.observe({mint:MINT,at,fdvUsd:price,
  sourceSegment:1,sequence:i+1,sourceAccepted:true,
  coverageStatus:'CONFIRMED',feedHealthy:true,side,sol:1,wallet,risk:risk(at)});
 const r=a.research.observe({mint:MINT,at,fdvUsd:price,
  sourceSegment:1,sequence:i+1,sourceAccepted:s.accepted,
  feedHealthy:true,side,wallet,structureRecord:a.structure.records.get(MINT),
  structureEvents:s.events,risk:risk(at)});
 assert.ok(r.events.some(x=>x.type==='dip_entry_group_closed'&&
  x.reason==='LOWER_LOW_AFTER_RECLAIM'));
 assert.equal([...a.research.groups.values()][0].status,'INVALIDATED');
 assert.equal(a.research.observedModels.CONTINUATION_BREAK,0);
});
test('coverage interruption and restart invalidate awaiting models without deleting evidence',()=>{
 const a=fixture({values:prices.slice(0,15)});
 const interrupted=a.research.invalidateMint(MINT,T+16*240,'STALE_FX');
 assert.equal(interrupted.length,1);
 assert.equal(interrupted[0].status,'INTERRUPTED');
 assert.equal(a.research.summary({now:T+4200}).counts.interrupted,1);
 const saved=JSON.parse(JSON.stringify(a.research.serialize({savedAt:T+4200})));
 const b=DipEntryResearchEngine.restore(saved);
 assert.equal(b.groups.size,1);
 assert.equal(b.proposals,1);
 assert.equal(b.events.length,a.research.events.length);
 assert.deepEqual(b.markRestart(T+5000),[],
  'Already interrupted research must not close twice');
 assert.equal(b.groups.size,1);
 assert.throws(()=>DipEntryResearchEngine.restore({version:99,groups:[]}));
});
test('DR4 never processes an unaccepted or out-of-segment price as a model',()=>{
 const a=fixture({values:prices.slice(0,15)});
 const group=[...a.research.groups.values()][0];
 const i=15,at=T+i*240;
 const rejected=a.research.observe({mint:MINT,at,fdvUsd:17000,
  sourceSegment:1,sequence:i+1,sourceAccepted:false,feedHealthy:true,
  side:'buy',wallet:'NewWallet',structureRecord:a.structure.records.get(MINT),
  structureEvents:[],risk:risk(at)});
 assert.equal(rejected.accepted,false);
 assert.equal(group.models.CONTINUATION_BREAK.status,'WAITING');
 const stale=a.research.observe({mint:MINT,at,fdvUsd:17000,
  sourceSegment:2,sequence:i+1,sourceAccepted:true,feedHealthy:true,
  side:'buy',wallet:'NewWallet',structureRecord:a.structure.records.get(MINT),
  structureEvents:[],risk:risk(at)});
 assert.equal(stale.accepted,false);
 assert.equal(a.research.receiptsRejected,2);
});
test('90s event expiry is observed only when a future covered event arrives',()=>{
 const a=fixture({values:prices.slice(0,15)});
 const i=15,at=T+15*240+90001;
 const s={sourceSegment:1,lastAt:at,activeEpisode:{}};
 const r=a.research.observe({mint:MINT,at,fdvUsd:15500,
  sourceSegment:1,sequence:i+1,sourceAccepted:true,feedHealthy:true,
  side:'buy',wallet:'A',structureRecord:s,
  structureEvents:[],risk:risk(at)});
 assert.equal(r.accepted,true);
 const g=[...a.research.groups.values()][0];
 // A long receive gap interrupts first; never assume a continuous fill.
 assert.equal(g.status,'INTERRUPTED');
 assert.equal(g.closeReason,'MISSING_CONTINUOUS_RECEIPTS');
});
test('earlier observed model evidence remains even if price later reaches prior peak',()=>{
 const a=fixture();
 const group=[...a.research.groups.values()][0];
 assert.equal(group.status,'COMPLETED');
 assert.equal(group.closeReason,'PRIOR_PEAK_REVISITED');
 assert.equal(a.research.invalidations,0);
 assert.equal(a.research.observedModels.FLOW_RECLAIM,1);
 assert.equal(a.research.observedModels.RETEST_BOUNCE,1);
});
test('research retention is bounded and ends active groups with traceable eviction',()=>{
 const e=new DipEntryResearchEngine({maxGroups:20});
 // Inject deterministic complete research records from independent episodes
 // without pretending any fills or P&L.
 for(let i=0;i<21;i++){
  const id='g'+i;
  e.groups.set(id,{
   id,mint:MINT,episodeId:id,sourceSegment:1,at:T+i,
   lastAt:T+i,status:'ACTIVE',structuralScreen:'WITHIN_EXPERIMENT',
   depthPct:20,reclaimFdvUsd:18000,
   lowFdvUsd:14500,peakFdvUsd:21000,
   riskAtReclaim:screenRiskAsOf(null,T+i),
   models:Object.fromEntries(DIP_ENTRY_MODELS.map(k=>[
    k,{model:k,status:'WAITING'}]))
  });
 }
 const events=e.prune(T+200);
 assert.equal(e.groups.size,20);
 assert.ok(events.some(x=>x.type==='dip_entry_group_closed'&&
  x.reason==='RESEARCH_CAPACITY_EVICTED'));
 assert.equal(e.evictions,1);
});
test('configuration and result contract keep every model separate and orders disabled',()=>{
 assert.throws(()=>new DipEntryResearchEngine({maxDepthPct:70}));
 assert.throws(()=>new DipEntryResearchEngine({continuationThresholdPct:20,
  continuationMaxChasePct:12}));
 assert.deepEqual(DIP_ENTRY_MODELS,[
  'FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK']);
 assert.equal(DEFAULT_DIP_ENTRY_RULES.continuationThresholdPct,5);
 const report=fixture().research.summary({now:T+8000});
 for(const field of ['entryApproved','controlsTrading','paperEntriesEnabled',
  'tradeSignalsEnabled','realOrdersEnabled','executionVerified'])
  assert.equal(report[field],false,field+' must remain false');
 assert.equal(report.counts.modelsObserved.FLOW_RECLAIM,1);
});
