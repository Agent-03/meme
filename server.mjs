import {createServer} from 'node:http';
import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs';
import {scoreEvidence} from './signals.mjs';
import {SubscriptionHygiene,hasLegacyOpenExposure} from './subscription-hygiene.mjs';
import {OrganicVolumeExpansion} from './organic-volume-expansion.mjs';
import {normalizeMarketCap,normalizeTrade,appendTrade,marketActivity,rollup,TradeDeduplicator} from './market.mjs';
import {loadTokenMetadata,metadataUriAllowed} from './metadata.mjs';
import {analyzeToken,chooseSubscriptionPlan,DEFAULT_RULES} from './decision.mjs';
import {coalescePaperDiagnostic} from './diagnostic-policy.mjs';
import {canAutoRemoveEntry} from './entry-lifecycle.mjs';
import {createLedger,recordLedger,publicLedger,saveLedger} from './ledger.mjs';
import {EventJournal,launchRecord,tradeRecord,isValidMint,extractChainOrder} from './journal.mjs';
import {replayMint} from './replay.mjs';
import {buildStrategyLab} from './strategy-lab.mjs';
import {listTradeHistory,tradeHistoryCsv} from './trade-history.mjs';
import {evaluateIntelligence,transitionIntelligence,INTELLIGENCE_RULES} from './intelligence.mjs';
import {advancePaperLedger,paperSummary,paperEntryAssessment,migrateLegacyPaperPosition,DEFAULT_PAPER_RULES} from './paper.mjs';
import {advanceShadowLedger,shadowSummary,summarizeShadowComparison} from './shadow.mjs';
import {advanceFirstAlertLedger,firstAlertSummary,summarizeFirstAlert,DEFAULT_FIRST_ALERT_RULES} from './first-alert.mjs';
import {FirstAlertFilterStudy,FIRST_ALERT_STUDY_VARIANTS} from './first-alert-filter-study.mjs';
import {firstAlertPaperAccount,FIRST_ALERT_FUNDED_MODE,DEFAULT_FIRST_ALERT_ACCOUNT_RULES} from './first-alert-account.mjs';
import {advanceSelectiveFirstAlertLedger,selectiveFirstAlertSummary,summarizeSelectiveFirstAlert,DEFAULT_SELECTIVE_FIRST_ALERT_RULES} from './selective-first-alert.mjs';
import {advanceSelectiveV21Ledger,selectiveV21Summary,summarizeSelectiveV21,assessV21EarlyScout,DEFAULT_SELECTIVE_V21_RULES} from './selective-first-alert-v21.mjs';
import {v21PaperAccount,DEFAULT_V21_ACCOUNT_RULES} from './selective-v21-account.mjs';
import {observedMarketPulse,updateObservedCrossing} from './market-pulse.mjs';
import {MarketObservationLedger,applyHistoricalMarketEvent,
 streamMarketObservationJournal} from './market-observations.mjs';
import {MarketSentimentEngine} from './market-sentiment.mjs';
import {DipDiscoveryEngine,applyDipHistoricalEvent} from './dip-discovery.mjs';
import {DipStructureEngine} from './dip-structure.mjs';
import {DipEntryResearchEngine} from './dip-entry-research.mjs';
import {DipPaperEngine} from './dip-paper.mjs';
import {analyzeDipStrategyResearch} from './dip-research-analysis.mjs';
import {buildProfitabilitySurvival} from './profitability-survival.mjs';
import {DipForwardValidator} from './dip-forward-validation.mjs';
import {RugRiskEngine} from './rug-risk-intelligence.mjs';
import {SolanaRugRpcProvider} from './onchain-risk-provider.mjs';
import {captureSentimentAtSignal,stampSentimentOnNewPosition,
 buildSentimentStrategyReport,sentimentStudyCsv,sentimentDecisionCsv} from './sentiment-strategy-study.mjs';
import {advanceRunnerHoldLedger,runnerHoldSummary,summarizeRunnerHold,DEFAULT_RUNNER_HOLD_RULES} from './runner-hold.mjs';
import {advanceFirstRunnerLedger,firstRunnerSummary,summarizeFirstRunner,DEFAULT_FIRST_RUNNER_RULES} from './first-runner.mjs';
import {advanceEarlyCapLedger,earlyCapSummary,summarizeEarlyCap,sniperEntryFailures,DEFAULT_EARLY_CAP_RULES} from './early-cap.mjs';
import {captureExecutionEvidence,reserveAssessment,summarizeExecutionCohort} from './execution.mjs';
import {positionSequenceFloor,positionRequiresCoverage,transitionPositionOnDismiss,
 interruptPositionCoverage,confirmPositionCoverage,reconcilePendingRestart,
 coverageSummary} from './position-lifecycle.mjs';
import {assessTradeFeed,explicitProviderQuotaNotice,protectQuotaSubscriptions,chooseStaleRecoveryProbe} from './feed-health.mjs';

// Research only: no wallet, transactions or order-execution paths.
const demo=process.argv.includes('--demo');
const envOverrides=[];
if(!demo)try{
 for(const line of readFileSync('.env','utf8').split(/\r?\n/)){
  const m=line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
  if(!m)continue;
  const key=m[1],value=m[2].trim();
  // Local .env is authoritative for the experiment modes: a stale shell
  // variable previously caused FOCUS_MODE=1 to run as false. Do not expose keys.
  const experimentConfig=/^(FOCUS_|FIRST_ALERT_PAPER_ENABLED$|FIRST_ALERT_ACCOUNT_|FIRST_ALERT_STUDY_|DIP_DISCOVERY_|RUG_RISK_|DIP_STRUCTURE_|DIP_ENTRY_RESEARCH_|DIP_PAPER_|DIP_FORWARD_|SELECTIVE_FIRST_ALERT_ENABLED$|SELECTIVE_V21_|PAPER_ACCOUNT_|RUNNER_HOLD_ENABLED$)/.test(key);
  if(experimentConfig){
   if(process.env[key]!==undefined&&process.env[key]!==value)envOverrides.push(key);
   process.env[key]=value;
  }else if(process.env[key]===undefined||process.env[key]==='')process.env[key]=value;
 }
}catch{}
const journalEnabled=!demo||process.env.JOURNAL_RECORD_DEMO==='1';
const journal=journalEnabled?new EventJournal({
 directory:process.env.JOURNAL_DIR||'.data/journal',
 flushMs:Math.max(25,Number(process.env.JOURNAL_FLUSH_MS)||125),
 retryLimit:Math.max(0,Math.min(8,Math.floor(Number(process.env.JOURNAL_WRITE_RETRIES??4)))),
 retryBaseMs:Math.max(5,Math.min(1000,Number(process.env.JOURNAL_RETRY_BASE_MS??35)))
}):null;
let shuttingDown=false;
// Bounded, read-only current-process activity for the dashboard.
// Records observed feed events and simulated strategy transitions only.
const dashboardActivity=[];
let dashboardActivitySequence=0;
const DASHBOARD_ACTIVITY_TYPES=new Set([
 'launch','trade','entry_signal','research_signal',
 'first_alert_trade','first_alert_study_trade','selective_first_alert_trade','selective_v21_trade',
 'coverage_gap','feed_health_transition','market_sentiment_transition',
 'rug_risk_snapshot'
]);
function record(event){
 if(!shuttingDown&&event&&DASHBOARD_ACTIVITY_TYPES.has(event.type)){
  dashboardActivity.push({
   id:++dashboardActivitySequence,
   type:event.type,at:Number.isFinite(event.at)?event.at:Date.now(),
   mint:typeof event.mint==='string'?event.mint:null,
   side:['buy','sell'].includes(event.side)?event.side:null,
   sol:Number.isFinite(event.sol)?event.sol:null,
   action:typeof event.action==='string'?event.action.slice(0,64):null,
   status:typeof event.status==='string'?event.status.slice(0,48):null,
   from:typeof event.from==='string'?event.from.slice(0,48):null,
   to:typeof event.to==='string'?event.to.slice(0,48):null
  });
  if(dashboardActivity.length>80)dashboardActivity.shift();
 }
 if(journal&&!shuttingDown)journal.append(event);
}
// Phase A research evidence is entirely independent of all strategy ledgers.
const marketObservationFile='.data/market-observations.json';
let marketObservations=new MarketObservationLedger();
let marketObservationCheckpoint=null,marketObservationRestoreWarning=null;
if(!demo)try{
 const checkpoint=JSON.parse(readFileSync(marketObservationFile,'utf8'));
 marketObservations=MarketObservationLedger.restore(checkpoint);
 marketObservationCheckpoint=checkpoint;
}catch(error){
 if(error?.code!=='ENOENT'){
  marketObservationRestoreWarning='Market observation checkpoint unavailable: '+
   String(error?.message||error).slice(0,120);
  marketObservations.missingJournalTail=true;
 }
}
function recordMarketEvents(events){for(const event of events)record(event)}
// DR.1 research-only high-cap discovery ledger, completely independent of
// funded paper accounts and original strategy conditions.
const dipDiscoveryPath='.data/dip-discovery.json';
const dipDiscoveryRules={
 enabled:process.env.DIP_DISCOVERY_ENABLED!=='0',
 maxCandidateAgeMs:Number(process.env.DIP_DISCOVERY_MONITOR_MS??720000),
 candidateFreshMs:Number(process.env.DIP_DISCOVERY_FRESH_MS??90000)
};
let dipDiscovery=new DipDiscoveryEngine(dipDiscoveryRules);
let dipDiscoveryCheckpoint=null,dipDiscoveryWarning=null,dipDiscoverySaveTimer=null;
if(!demo)try{
 const checkpoint=JSON.parse(readFileSync(dipDiscoveryPath,'utf8'));
 dipDiscovery=DipDiscoveryEngine.restore(checkpoint,dipDiscoveryRules);
 dipDiscoveryCheckpoint=checkpoint;
}catch(error){
 if(error?.code!=='ENOENT'){
  dipDiscoveryWarning='DR1 high-cap checkpoint unavailable: '+
   String(error?.message||error).slice(0,130);
  // Fail closed for DR.1, never overwrite recoverable evidence.
  dipDiscovery.rules.enabled=false;
 }
}
function saveDipDiscovery(){
 if(demo||dipDiscoveryWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=dipDiscoveryPath+'.tmp';
  writeFileSync(temp,JSON.stringify({
   ...dipDiscovery.serialize({
    savedAt:Date.now(),
    journalCursor:journal?{runId:journal.runId,seq:journal.sequence}:null
   }),
   feedStatus:marketObservations.feedStatus
  }));
  renameSync(temp,dipDiscoveryPath);
 }catch(error){
  dipDiscoveryWarning='DR1 high-cap save failed: '+
   String(error?.message||error).slice(0,130);
  dipDiscovery.rules.enabled=false;
 }
}
function queueDipDiscoverySave(){
 if(demo||dipDiscoveryWarning||dipDiscoverySaveTimer)return;
 dipDiscoverySaveTimer=setTimeout(()=>{
  dipDiscoverySaveTimer=null;saveDipDiscovery();
 },650);
 dipDiscoverySaveTimer.unref?.();
}
async function recoverDipDiscoveryTail(){
 if(!dipDiscoveryCheckpoint||!dipDiscovery.rules.enabled||demo)return;
 const cursor=dipDiscoveryCheckpoint.journalCursor;
 if(!cursor?.runId||!Number.isSafeInteger(cursor.seq)||
  !Number.isFinite(dipDiscoveryCheckpoint.savedAt)){
  dipDiscovery.recoveryIncomplete=true;return;
 }
 let feedStatus=dipDiscoveryCheckpoint.feedStatus||'UNKNOWN',recovered=0;
 try{
  for await(const event of streamMarketObservationJournal({
   directory:journal?.directory||'.data/journal',
   fromAt:Math.max(0,dipDiscoveryCheckpoint.savedAt-1000)
  })){
   if(event.runId===cursor.runId&&event.seq<=cursor.seq)continue;
   if(event.runId!==cursor.runId&&event.at<dipDiscoveryCheckpoint.savedAt)
    continue;
   if(event.type==='feed_health_transition'){
    feedStatus=event.to;continue;
   }
   if(!['launch','trade','subscription_requested','subscription_confirmed',
    'coverage_gap','subscription_closed','subscription_timeout'].includes(event.type))
    continue;
   if(++recovered>100000){
    dipDiscovery.recoveryIncomplete=true;break;
   }
   applyDipHistoricalEvent(dipDiscovery,event,feedStatus);
  }
  dipDiscovery.recoveredTailEvents=recovered;
 }catch(error){
  dipDiscovery.recoveryIncomplete=true;
  dipDiscoveryWarning='DR1 tail recovery failed (no fabricated data): '+
   String(error?.message||error).slice(0,100);
  dipDiscovery.rules.enabled=false;
 }
}
// DR.2 independent, strictly read-only rug-risk intelligence.
// Unknown on-chain, related-wallet, and sell-route evidence NEVER means safe.
const rugRiskPath='.data/rug-risk-intelligence.json';
const rugRiskRules={
 enabled:process.env.RUG_RISK_ENABLED!=='0',
 maxScansPerHour:Number(process.env.RUG_RISK_RPC_MAX_SCANS_PER_HOUR??90),
 rpcRecheckMs:Number(process.env.RUG_RISK_RPC_RECHECK_MS??180000),
 rpcErrorRetryMs:Number(process.env.RUG_RISK_RPC_ERROR_RETRY_MS??60000),
 creatorCautionSellSol:Number(process.env.RUG_RISK_CREATOR_SELL_CAUTION_SOL??1.25),
 creatorHighRiskSellSol:Number(process.env.RUG_RISK_CREATOR_SELL_HIGH_SOL??5)
};
let rugRisk=new RugRiskEngine(rugRiskRules);
let rugRiskCheckpoint=null,rugRiskWarning=null,rugRiskSaveTimer=null;
if(!demo)try{
 const checkpoint=JSON.parse(readFileSync(rugRiskPath,'utf8'));
 rugRisk=RugRiskEngine.restore(checkpoint,rugRiskRules);
 rugRiskCheckpoint=checkpoint;
}catch(error){
 if(error?.code!=='ENOENT'){
  rugRiskWarning='DR2 rug risk checkpoint unavailable: '+
   String(error?.message||error).slice(0,130);
  rugRisk.rules.enabled=false;
 }
}
const rugRpc=new SolanaRugRpcProvider({
 rpcUrl:process.env.RUG_RISK_RPC_URL||process.env.SOLANA_RPC_URL||null,
 timeoutMs:Number(process.env.RUG_RISK_RPC_TIMEOUT_MS??4500)
});
let rugRiskScanning=false;
function saveRugRisk(){
 if(demo||rugRiskWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const file=rugRiskPath+'.tmp';
  writeFileSync(file,JSON.stringify(rugRisk.serialize({savedAt:Date.now()})));
  renameSync(file,rugRiskPath);
 }catch(error){
  rugRiskWarning='DR2 rug risk persistence failed: '+
   String(error?.message||error).slice(0,130);
  rugRisk.rules.enabled=false;
 }
}
function queueRugRiskSave(){
 if(demo||rugRiskWarning||rugRiskSaveTimer)return;
 rugRiskSaveTimer=setTimeout(()=>{rugRiskSaveTimer=null;saveRugRisk()},600);
 rugRiskSaveTimer.unref?.();
}
// All three RPC methods are read-only; calls only occur for real monitored
// high-cap tokens, with no full-wallet scan or fabricated historical data.
async function refreshRugRisk(){
 if(demo||!rugRisk.rules.enabled||!rugRpc.configured||rugRiskScanning)return;
 const now=Date.now();
 if(feedHealth(now).status!=='HEALTHY')return;
 const candidates=[...dipDiscovery.records.values()].filter(t=>
  Number.isFinite(t.firstAbove15kAt)&&t.coverageStatus==='CONFIRMED'&&
  dipDiscovery.candidate(t.mint,now)&&
  items.has(t.mint)&&confirmed.has(t.mint));
 candidates.sort((a,b)=>
  (rugRisk.records.get(a.mint)?.onchainAt??0)-
  (rugRisk.records.get(b.mint)?.onchainAt??0)||
  (b.lastCoveredAt??0)-(a.lastCoveredAt??0)||
  a.mint.localeCompare(b.mint));
 const selected=candidates.find(t=>now>=
  (rugRisk.records.get(t.mint)?.nextScanAt??0));
 if(!selected||!rugRisk.markScanStarted(selected.mint,now))return;
 rugRiskScanning=true;queueRugRiskSave();
 try{
  const receipt=await rugRpc.scanMint(selected.mint,{now});
  rugRisk.acceptOnchain(selected.mint,receipt,Date.now());
  const summary=rugRisk.assess(selected.mint,{
   now:Date.now(),discovery:dipDiscovery.records.get(selected.mint)
  });
  record({type:'rug_risk_snapshot',mint:selected.mint,at:Date.now(),
   source:'READONLY_SOLANA_RPC',
   status:summary.riskStatus,flags:summary.riskFlags,
   unknowns:summary.unknowns,
   sourceSlot:receipt.authority?.slot??null,
   partialErrors:receipt.partialErrors??[],researchOnly:true});
 }catch(error){
  const message=String(error?.message||'RPC_UNAVAILABLE');
  rugRisk.markScanFailure(selected.mint,Date.now(),
   message.startsWith('RPC_')?message:'RPC_FAILED');
  record({type:'rug_risk_snapshot',mint:selected.mint,at:Date.now(),
   source:'READONLY_SOLANA_RPC',status:'INCOMPLETE',
   reason:message.startsWith('RPC_')?message:'RPC_FAILED',
   researchOnly:true});
 }finally{
  rugRiskScanning=false;queueRugRiskSave();emit();
 }
}
// DR.3 strictly observed pullback research. Consumes only successful DR.1
// covered trade receipts and has no strategy or funded-paper-account hooks.
const dipStructurePath='.data/dip-structure.json';
const dipStructureRules={
 enabled:process.env.DIP_STRUCTURE_ENABLED!=='0',
 minImpulsePct:Number(process.env.DIP_STRUCTURE_MIN_IMPULSE_PCT??20),
 stabilizationBouncePct:Number(process.env.DIP_STRUCTURE_STABILIZATION_BOUNCE_PCT??2),
 reclaimBouncePct:Number(process.env.DIP_STRUCTURE_RECLAIM_BOUNCE_PCT??6),
 collapsePct:Number(process.env.DIP_STRUCTURE_COLLAPSE_PCT??50)
};
let dipStructure=new DipStructureEngine(dipStructureRules);
let dipStructureWarning=null,dipStructureSaveTimer=null;
if(!demo)try{
 const saved=JSON.parse(readFileSync(dipStructurePath,'utf8'));
 dipStructure=DipStructureEngine.restore(saved,dipStructureRules);
}catch(error){
 if(error?.code!=='ENOENT'){
  dipStructureWarning='DR3 pullback checkpoint unavailable: '+
   String(error?.message||error).slice(0,130);
  // Never replace a corrupt file or invent unobserved price structure.
  dipStructure.rules.enabled=false;
 }
}
function saveDipStructure(){
 if(demo||dipStructureWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temporary=dipStructurePath+'.tmp';
  writeFileSync(temporary,JSON.stringify(dipStructure.serialize({
   savedAt:Date.now()
  })));
  renameSync(temporary,dipStructurePath);
 }catch(error){
  dipStructureWarning='DR3 pullback save failed: '+
   String(error?.message||error).slice(0,130);
  dipStructure.rules.enabled=false;
 }
}
function queueDipStructureSave(){
 if(demo||dipStructureWarning||dipStructureSaveTimer)return;
 dipStructureSaveTimer=setTimeout(()=>{
  dipStructureSaveTimer=null;saveDipStructure();
 },600);
 dipStructureSaveTimer.unref?.();
}
function journalDipStructureEvents(events){
 if(!events.length)return;
 for(const receipt of events)record(receipt);
 // Flush state near any transition, even when active prices are sparse.
 saveDipStructure();
}
// DR.4 research-only frozen entry-model observations; no paper orders,
// real orders, accounts or entry signals. One independent atomic checkpoint.
const dipEntryResearchPath='.data/dip-entry-research.json';
const dipEntryResearchRules={
 enabled:process.env.DIP_ENTRY_RESEARCH_ENABLED!=='0',
 minDepthPct:Number(process.env.DIP_ENTRY_RESEARCH_MIN_DEPTH_PCT??10),
 maxDepthPct:Number(process.env.DIP_ENTRY_RESEARCH_MAX_DEPTH_PCT??30),
 maxCandidateAgeMs:Number(process.env.DIP_ENTRY_RESEARCH_WINDOW_MS??90000),
 continuationThresholdPct:Number(process.env.DIP_ENTRY_RESEARCH_BREAKOUT_PCT??5),
 continuationMaxChasePct:Number(process.env.DIP_ENTRY_RESEARCH_MAX_CHASE_PCT??12)
};
let dipEntryResearch=new DipEntryResearchEngine(dipEntryResearchRules);
let dipEntryResearchWarning=null,dipEntryResearchSaveTimer=null;
if(!demo)try{
 const saved=JSON.parse(readFileSync(dipEntryResearchPath,'utf8'));
 dipEntryResearch=DipEntryResearchEngine.restore(saved,dipEntryResearchRules);
}catch(error){
 if(error?.code!=='ENOENT'){
  dipEntryResearchWarning='DR4 confirmation checkpoint unavailable: '+
   String(error?.message||error).slice(0,130);
  dipEntryResearch.rules.enabled=false;
 }
}
function saveDipEntryResearch(){
 if(demo||dipEntryResearchWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temporary=dipEntryResearchPath+'.tmp';
  writeFileSync(temporary,JSON.stringify(dipEntryResearch.serialize({
   savedAt:Date.now()
  })));
  renameSync(temporary,dipEntryResearchPath);
 }catch(error){
  dipEntryResearchWarning='DR4 confirmation persistence failed: '+
   String(error?.message||error).slice(0,130);
  dipEntryResearch.rules.enabled=false;
 }
}
function queueDipEntryResearchSave(){
 if(demo||dipEntryResearchWarning||dipEntryResearchSaveTimer)return;
 dipEntryResearchSaveTimer=setTimeout(()=>{
  dipEntryResearchSaveTimer=null;saveDipEntryResearch();
 },650);
 dipEntryResearchSaveTimer.unref?.();
}
function journalDipEntryResearchEvents(events){
 if(!events?.length)return;
 for(const receipt of events)record(receipt);
 saveDipEntryResearch();
}
// Independent research-only OVE observation ledger (never a paper order).
const organicFile='.data/organic-volume-expansion.json';
let organic=new OrganicVolumeExpansion({
 enabled:process.env.ORGANIC_VOLUME_RESEARCH_ENABLED!=='0'
});
let organicWarning=null,organicSaveTimer=null;
if(!demo)try{
 organic=OrganicVolumeExpansion.restore(
  JSON.parse(readFileSync(organicFile,'utf8')),
  {enabled:organic.rules.enabled});
}catch(error){
 if(error?.code!=='ENOENT'){
  organicWarning='OVE ledger recovery failed: '+String(error?.message||error).slice(0,110);
  organic.rules.enabled=false;
 }
}
function saveOrganic(){
 if(demo||organicWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const tmp=organicFile+'.tmp';
  writeFileSync(tmp,JSON.stringify(organic.serialize()));
  renameSync(tmp,organicFile);
 }catch(error){
  organicWarning='OVE ledger write failed: '+String(error?.message||error).slice(0,110);
  organic.rules.enabled=false;
 }
}
function queueOrganicSave(){
 if(demo||organicWarning||organicSaveTimer)return;
 organicSaveTimer=setTimeout(()=>{organicSaveTimer=null;saveOrganic()},400);
 organicSaveTimer.unref?.();
}
// DR.5–DR.8 independent, read-only outcomes research. DR.5 balances are
// hypothetical and completely isolated from all existing paper strategies.
const dipPaperFile='.data/dip-paper-models.json';
const dipPaperRules={
 enabled:process.env.DIP_PAPER_ENABLED!=='0',
 startingCashUsd:Number(process.env.DIP_PAPER_STARTING_USD??1000),
 stakeUsd:Number(process.env.DIP_PAPER_STAKE_USD??50),
 maxOpenPerModel:Number(process.env.DIP_PAPER_MAX_OPEN_PER_MODEL??3),
 stopLossPct:Number(process.env.DIP_PAPER_STOP_LOSS_PCT??12),
 firstTargetPct:Number(process.env.DIP_PAPER_TARGET_PCT??25),
 trailingPct:Number(process.env.DIP_PAPER_TRAILING_PCT??15),
 maxHoldMs:Number(process.env.DIP_PAPER_MAX_HOLD_MS??180000)
};
let dipPaper=new DipPaperEngine(dipPaperRules);
let dipPaperWarning=null,dipPaperTimer=null;
if(!demo)try{
 dipPaper=DipPaperEngine.restore(
  JSON.parse(readFileSync(dipPaperFile,'utf8')),dipPaperRules);
}catch(error){
 if(error?.code!=='ENOENT'){
  dipPaperWarning='DR5 paper ledger unavailable: '+
   String(error?.message||error).slice(0,130);
  dipPaper.rules.enabled=false;
 }
}
const dipForwardFile='.data/dip-forward-validation.json';
const dipForwardRules={
 enabled:process.env.DIP_FORWARD_ENABLED!=='0',
 minClosedPerModel:Number(process.env.DIP_FORWARD_MIN_CLOSED??50),
 minDistinctDays:Number(process.env.DIP_FORWARD_MIN_DAYS??12)
};
let dipForward=new DipForwardValidator(dipForwardRules);
let dipForwardWarning=null,dipForwardTimer=null;
if(!demo)try{
 dipForward=DipForwardValidator.restore(
  JSON.parse(readFileSync(dipForwardFile,'utf8')),dipForwardRules);
}catch(error){
 if(error?.code!=='ENOENT'){
  dipForwardWarning='DR8 forward registration unavailable: '+
   String(error?.message||error).slice(0,130);
  dipForward.rules.enabled=false;
  dipForward.quarantinedReason='CHECKPOINT_UNAVAILABLE';
 }
}
// Hash the rule choices recorded BEFORE forward data is accepted.
// A restart with changed rules quarantines the cohort, never rewrites it.
const dipForwardRegistration={
 paperRules:dipPaper.rules,
 entryRules:dipEntryResearch.rules,
 structureRules:dipStructure.rules,
 forwardRules:dipForward.rules,
 sourceContract:'DR1_DR3_DR4_COVERED_RECEIPTS',
 paperExecution:'HYPOTHETICAL_CONSTANT_PRODUCT_MODEL_ONLY',
 applicationVersion:'DR8.1'
};
let dipResearchCacheVersion=null,dipResearchCache=null;
let dipForwardCacheVersion=null,dipForwardCache=null;
function dipResearchReport(){
 const v=dipPaper.lastEventId;
 if(v!==dipResearchCacheVersion||!dipResearchCache){
  dipResearchCache=analyzeDipStrategyResearch(dipPaper.summary({limit:30}));
  dipResearchCacheVersion=v;
 }
 return dipResearchCache;
}
let survivalCacheKey=null,survivalCache=null;
function survivalReport(now=Date.now()){
 const health=feedHealth(now),disk=journalState();
 const key=[dipPaper.lastEventId,dipForward.lastConsumedEventId,
  dipForward.quarantinedReason,health.status,disk.healthy,
  disk.fullyFlushed,disk.hasKnownGaps].join('|');
 if(!survivalCache||survivalCacheKey!==key){
  survivalCache=buildProfitabilitySurvival({
   paper:dipPaper,discovery:dipDiscovery,
   entryResearch:dipEntryResearch,forward:dipForwardReport(),
   feedStatus:health.status,journalStatus:disk,now
  });
  survivalCacheKey=key;
 }
 return survivalCache;
}
function dipForwardReport(){
 const v=dipForward.lastConsumedEventId+'|'+dipForward.quarantinedReason;
 if(v!==dipForwardCacheVersion||!dipForwardCache){
  dipForwardCache=dipForward.summary();
  dipForwardCacheVersion=v;
 }
 return dipForwardCache;
}
function saveDipPaper(){
 if(demo||dipPaperWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temporary=dipPaperFile+'.tmp';
  writeFileSync(temporary,JSON.stringify(dipPaper.serialize({savedAt:Date.now()})));
  renameSync(temporary,dipPaperFile);
 }catch(error){
  dipPaperWarning='DR5 paper ledger could not be persisted: '+
   String(error?.message||error).slice(0,130);
  dipPaper.rules.enabled=false;
 }
}
function saveDipForward(){
 if(demo||dipForwardWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temporary=dipForwardFile+'.tmp';
  writeFileSync(temporary,JSON.stringify(dipForward.serialize({savedAt:Date.now()})));
  renameSync(temporary,dipForwardFile);
 }catch(error){
  dipForwardWarning='DR8 forward registration save failed: '+
   String(error?.message||error).slice(0,130);
  dipForward.rules.enabled=false;
  dipForward.quarantinedReason='CHECKPOINT_WRITE_FAILED';
 }
}
function queueDipPaperSave(){
 if(demo||dipPaperWarning||dipPaperTimer)return;
 dipPaperTimer=setTimeout(()=>{dipPaperTimer=null;saveDipPaper()},600);
 dipPaperTimer.unref?.();
}
function queueDipForwardSave(){
 if(demo||dipForwardWarning||dipForwardTimer)return;
 dipForwardTimer=setTimeout(()=>{dipForwardTimer=null;saveDipForward()},600);
 dipForwardTimer.unref?.();
}
function journalDipPaperEvents(events){
 if(!events?.length)return;
 for(const e of events)record(e);
 const used=dipForward.consume(events);
 saveDipPaper();
 if(used||dipForward.quarantinedReason)saveDipForward();
 dipResearchCacheVersion=null;dipForwardCacheVersion=null;
}
// Phase B observes Phase A only; no strategy or funded-account path reads this.
const sentimentPath='.data/market-sentiment.json';
let marketSentiment=new MarketSentimentEngine();
let marketSentimentSaveWarning=null;
if(!demo)try{
 marketSentiment=MarketSentimentEngine.restore(
  JSON.parse(readFileSync(sentimentPath,'utf8')));
}catch(e){
 if(e?.code!=='ENOENT')marketSentimentSaveWarning=
  'Historical sentiment timeline not restored: '+String(e?.message||e).slice(0,100);
}
function saveMarketSentiment(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=sentimentPath+'.tmp';
  writeFileSync(temp,JSON.stringify(marketSentiment.serialize()));
  renameSync(temp,sentimentPath);
 }catch(error){
  marketSentimentSaveWarning='Market sentiment history save failed: '+
   String(error?.message||error).slice(0,110);
 }
}
function updateMarketSentiment(now=Date.now()){
 const events=marketSentiment.calculate(marketObservations,now);
 recordMarketEvents(events);
 if(events.length)emit();
}
function saveMarketObservations(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const cursor=journal?{runId:journal.runId,seq:journal.sequence}:null;
  const data=marketObservations.serialize({savedAt:Date.now(),journalCursor:cursor});
  const temp=marketObservationFile+'.tmp';
  writeFileSync(temp,JSON.stringify(data));renameSync(temp,marketObservationFile);
 }catch(error){
  marketObservationRestoreWarning='Market observation checkpoint save failed: '+
   String(error?.message||error).slice(0,120);
  marketObservations.missingJournalTail=true;
 }
}
async function recoverMarketObservationTail(){
 if(!marketObservationCheckpoint||demo)return;
 const checkpoint=marketObservationCheckpoint;
 if(!Number.isFinite(checkpoint.savedAt)||!checkpoint.journalCursor?.runId||
  !Number.isSafeInteger(checkpoint.journalCursor?.seq)){
  marketObservations.missingJournalTail=true;return;
 }
 let seen=0;
 try{
  for await(const event of streamMarketObservationJournal({
   directory:journal?.directory||'.data/journal',
   fromAt:Math.max(0,checkpoint.savedAt-1000)})){
   if(event.runId===checkpoint.journalCursor.runId&&
    event.seq<=checkpoint.journalCursor.seq)continue;
   if(event.runId!==checkpoint.journalCursor.runId&&
    event.at<checkpoint.savedAt)continue;
   if(!['launch','trade','subscription_requested','subscription_confirmed',
    'subscription_closed','subscription_timeout','coverage_gap',
    'feed_health_transition','market_observation_outcome'].includes(event.type))continue;
   if(++seen>100000){marketObservations.missingJournalTail=true;break}
   applyHistoricalMarketEvent(marketObservations,event);
  }
  marketObservations.recoveredTailEvents=seen;
 }catch(error){
  marketObservations.missingJournalTail=true;
  marketObservationRestoreWarning='Market observation tail replay failed: '+
   String(error?.message||error).slice(0,120);
 }
}
function journalState(){return journal?journal.status():{
 enabled:false,storage:null,queued:0,inflight:0,buffered:0,written:0,dropped:0,
 writeFailures:0,healthy:false,fullyFlushed:false,hasKnownGaps:false,
 lastError:null,complete:false,note:'Synthetic demo journaling disabled by default'
}};
// Focused console is now the default. Old strategy histories remain readable,
 // and pre-existing positions still follow saved exit rules; new legacy
 // research entries are paused unless explicitly opted back in.
const legacyNewEntriesEnabled=process.env.LEGACY_NEW_ENTRIES_ENABLED==='1';
const subscriptionHygiene=new SubscriptionHygiene({
 enabled:!demo&&process.env.SUBSCRIPTION_HYGIENE_ENABLED!=='0',
 initialGraceMs:Number(process.env.HYGIENE_INITIAL_GRACE_MS??35000),
 zeroVolumeMs:Number(process.env.HYGIENE_ZERO_VOLUME_MS??40000),
 lowVolumeWindowMs:Number(process.env.HYGIENE_LOW_VOLUME_WINDOW_MS??30000),
 minWindowTrades:Number(process.env.HYGIENE_MIN_WINDOW_TRADES??3),
 minBuySol:Number(process.env.HYGIENE_MIN_BUY_SOL??0.18),
 cooldownMs:Number(process.env.HYGIENE_RETRY_COOLDOWN_MS??120000),
 maxAgeMs:Number(process.env.HYGIENE_MAX_MONITOR_MS??300000)
});
// R.10A receipt-level quality audit. Counters are this-process only;
 // immutable journal trade records preserve their evidence for later export.
const executionAuditStartedAt=Date.now();
const executionEvidenceAudit={
 observed:0,explicitContext:0,sourceCorroborated:0,
 unverifiedContext:0,modelReserveEligible:0,
 realRouteQuotesVerified:0,realFillsVerified:0,
 byContextStatus:{},byFailure:{},recent:[]
};
function observeExecutionEvidence(evidence,mint,at){
 const result=reserveAssessment(evidence);
 const status=result.contextStatus||'NO_RECEIPT';
 executionEvidenceAudit.observed++;
 executionEvidenceAudit.byContextStatus[status]=
  (executionEvidenceAudit.byContextStatus[status]||0)+1;
 if(status==='EXPLICIT_PROVIDER_TRUE')executionEvidenceAudit.explicitContext++;
 else if(status==='CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS')
  executionEvidenceAudit.sourceCorroborated++;
 else executionEvidenceAudit.unverifiedContext++;
 if(result.available)executionEvidenceAudit.modelReserveEligible++;
 for(const code of result.failedChecks||[])executionEvidenceAudit.byFailure[code]=
  (executionEvidenceAudit.byFailure[code]||0)+1;
 executionEvidenceAudit.recent.push({
  at,mint,
  source:evidence?.observedSource||null,
  status,provenance:result.contextProvenance,
  modeledReserveEligible:result.available,
  primaryBlock:result.reason,
  failures:(result.failedChecks||[]).slice(0,9),
  contextFailureDetail:result.contextFailureDetail||null,
  corroborationFailures:(result.corroborationFailures||[]).slice(0,12),
  executableRouteVerified:false
 });
 if(executionEvidenceAudit.recent.length>36)executionEvidenceAudit.recent.shift();
 return result;
}
function executionEvidenceReport(now=Date.now()){
 return {
  version:1,researchOnly:true,realOrdersEnabled:false,
  scope:'CURRENT_PROCESS_RECEIVED_TRADE_EVENTS',startedAt:executionAuditStartedAt,at:now,
  counters:{
   observed:executionEvidenceAudit.observed,
   explicitContext:executionEvidenceAudit.explicitContext,
   sourceCorroborated:executionEvidenceAudit.sourceCorroborated,
   unverifiedContext:executionEvidenceAudit.unverifiedContext,
   modelReserveEligible:executionEvidenceAudit.modelReserveEligible,
   realRouteQuotesVerified:0,realFillsVerified:0
  },
  byContextStatus:{...executionEvidenceAudit.byContextStatus},
  byFailure:{...executionEvidenceAudit.byFailure},
  recent:executionEvidenceAudit.recent.slice(-18).reverse(),
  warning:'SOURCE_CORROBORATED means MODEL_ONLY reserve assumptions, not provider attestation or executable swaps. Historic days require retained journals.'
 };
}
const apiKey=process.env.PUMPDEV_API_KEY||'';
const port=Number(process.env.PORT||8787);
const maxSubscriptions=Math.max(0,Math.min(1000,Number(process.env.MAX_TRACKED_TOKENS||8)));
const dipResearchSlots=Math.max(0,Math.min(3,
 Math.floor(Number(process.env.DIP_DISCOVERY_SLOTS??3))));
if(!Number.isFinite(dipResearchSlots))
 throw Error('Invalid DR.1 slot budget');
const enforceLocalQuota=process.env.ENFORCE_LOCAL_QUOTA==='1';
const feedStaleMs=Number(process.env.TRADE_FEED_STALE_MS??45000);
const feedMinimumLaunches=Number(process.env.TRADE_FEED_MIN_LAUNCHES??3);
const feedProbeIntervalMs=Number(process.env.TRADE_FEED_PROBE_INTERVAL_MS??60000);
if(!Number.isFinite(feedStaleMs)||feedStaleMs<1000||feedStaleMs>3600000||
 !Number.isInteger(feedMinimumLaunches)||feedMinimumLaunches<1||feedMinimumLaunches>1000||
 !Number.isFinite(feedProbeIntervalMs)||feedProbeIntervalMs<1000||feedProbeIntervalMs>3600000)
 throw Error('Invalid trade-feed watchdog configuration');
const discoveryReserve=Math.max(0,Math.min(100,Math.floor(Number(process.env.DISCOVERY_SLOT_RESERVE??3))));
const trackingMs=Math.max(5000,Math.min(300000,Number(process.env.TRACK_DURATION_SECONDS||120)*1000));
// Focus mode supersedes legacy 6K/9K watch-band values and 3K–4K sniper
// settings, so old .env files cannot silently block 4K–5K entries.
const focusEnabled=process.env.FOCUS_MODE==='1';
const focusEntryMinUsd=Number(process.env.FOCUS_ENTRY_MIN_USD??4000);
const focusEntryMaxUsd=Number(process.env.FOCUS_ENTRY_MAX_USD??5500);
if(!Number.isFinite(focusEntryMinUsd)||!Number.isFinite(focusEntryMaxUsd)||
 focusEntryMinUsd<500||focusEntryMaxUsd<=focusEntryMinUsd||
 focusEntryMaxUsd>50000)
 throw Error('Invalid focus FDV band: FOCUS_ENTRY_MIN_USD / FOCUS_ENTRY_MAX_USD');

const rules={...DEFAULT_RULES,focusMode:focusEnabled,
 // Pre-Sniper focused discovery; no special $4K–$6.9K priority.
 entryMinUsd:focusEnabled?focusEntryMinUsd:Number(process.env.ENTRY_WATCH_MIN_USD||9000),
 entryMaxUsd:focusEnabled?focusEntryMaxUsd:Number(process.env.ENTRY_WATCH_MAX_USD||10000),
 minBuySol:Number(process.env.MIN_15S_BUY_SOL||0.35),
 minUniqueBuyers:Number(process.env.MIN_15S_UNIQUE_BUYERS||3),
 rugDropPct:Number(process.env.SUSPECTED_COLLAPSE_DROP||0.4),
 earlyMinUsd:focusEnabled?focusEntryMinUsd:Number(process.env.EARLY_ENTRY_MIN_USD||6000),
 breakoutMaxUsd:Number(process.env.BREAKOUT_MAX_USD||25000),
 absorptionMaxUsd:Number(process.env.ABSORPTION_MAX_USD||18000),
 discoveryReserve,
 monitorMs:Math.min(180000,trackingMs),entryMs:trackingMs,
 highCapResearchEnabled:dipDiscovery.rules.enabled,
 highCapResearchSlots:dipResearchSlots};
if(rules.entryMinUsd>=rules.entryMaxUsd)throw Error('ENTRY_WATCH_MIN_USD must be below ENTRY_WATCH_MAX_USD');
if(rules.earlyMinUsd>rules.entryMinUsd||rules.breakoutMaxUsd<=rules.entryMaxUsd)
 throw Error('EARLY_ENTRY_MIN_USD must be <= entry minimum and BREAKOUT_MAX_USD must exceed the entry maximum');
const intelligenceRules={...INTELLIGENCE_RULES,
 fastEntryMinUsd:Number(process.env.FAST_ENTRY_MIN_USD||6000),
 fastEntryMaxUsd:Number(process.env.FAST_ENTRY_MAX_USD||10000),
 targetMinUsd:Number(process.env.EXIT_ZONE_MIN_USD||10000),
 targetMaxUsd:Number(process.env.EXIT_ZONE_MAX_USD||11000),
 runnerMinBuySol3s:Number(process.env.RUNNER_MIN_3S_BUY_SOL||0.6),
 fadeCurrentToPriorRatio:Number(process.env.VOLUME_FADE_RATIO||0.42)
};
for(const k of ['fastEntryMinUsd','fastEntryMaxUsd','targetMinUsd','targetMaxUsd',
 'runnerMinBuySol3s','fadeCurrentToPriorRatio']){
 if(!Number.isFinite(intelligenceRules[k])||intelligenceRules[k]<=0)
  throw Error('Invalid fast-signal configuration: '+k);
}
if(intelligenceRules.fastEntryMaxUsd>intelligenceRules.targetMaxUsd||
 intelligenceRules.targetMinUsd>=intelligenceRules.targetMaxUsd)
 throw Error('Exit zone and fast entry FDV ranges conflict');
const paperRules={...DEFAULT_PAPER_RULES,
 enabled:!focusEnabled&&process.env.PAPER_TRADING_ENABLED!=='0',
 stakeUsd:Number(process.env.PAPER_STAKE_USD||100),
 entryMinUsd:Number(process.env.PAPER_ENTRY_MIN_USD||6000),
 entryMaxUsd:Number(process.env.PAPER_ENTRY_MAX_USD||8500),
 firstTargetUsd:Number(process.env.PAPER_FIRST_TARGET_USD||10000),
 finalTargetUsd:Number(process.env.PAPER_FINAL_TARGET_USD||15000),
 firstTakeFraction:Number(process.env.PAPER_FIRST_TAKE_FRACTION||0.70),
 entrySlippageBps:Number(process.env.PAPER_ENTRY_SLIPPAGE_BPS||100),
 exitSlippageBps:Number(process.env.PAPER_EXIT_SLIPPAGE_BPS||100),
 feeBpsPerSide:Number(process.env.PAPER_FEE_BPS||30),
 maxHoldMs:Number(process.env.PAPER_MAX_HOLD_MS||60000),
 absoluteMaxHoldMs:Number(process.env.PAPER_ABSOLUTE_MAX_HOLD_MS||180000),
 minSignalConfirmMs:Number(process.env.PAPER_CONFIRM_MS||3000),
 maxEntryWaitMs:Number(process.env.PAPER_ENTRY_TIMEOUT_MS||9000),
 minPreviousBuySol3s:Number(process.env.PAPER_MIN_PREVIOUS_3S_BUY_SOL||0.15),
 postTakeProfitTrailPct:Number(process.env.PAPER_POST_TP_TRAIL_PCT||0.12),
 fastVolumeEnabled:process.env.PAPER_FAST_VOLUME_ENABLED!=='0',
 fastConfirmMs:Number(process.env.PAPER_FAST_CONFIRM_MS??650),
 fastMinBuySol5s:Number(process.env.PAPER_FAST_MIN_BUY_SOL_5S??3.0),
 fastBuySellRatio5s:Number(process.env.PAPER_FAST_BUY_SELL_RATIO??1.5),
 fastMaxConcentration:Number(process.env.PAPER_FAST_MAX_WALLET_SHARE??0.85),
 exitExecutionDelayMs:Number(process.env.PAPER_EXIT_EXECUTION_DELAY_MS??0),
 postExitMonitorEnabled:process.env.PAPER_POST_EXIT_MONITOR_ENABLED!=='0'
};
const maxPaperPositions=Math.max(1,Math.min(50,Math.floor(Number(process.env.MAX_OPEN_PAPER_POSITIONS||20))));
const shadowEnabled=!focusEnabled&&process.env.PAPER_SHADOW_ENABLED!=='0';
const firstAlertAccountRules={...DEFAULT_FIRST_ALERT_ACCOUNT_RULES,
 enabled:process.env.FIRST_ALERT_ACCOUNT_ENABLED!=='0',
 startingCashUsd:Number(process.env.FIRST_ALERT_ACCOUNT_STARTING_USD??1000),
 stakeUsd:Number(process.env.FIRST_ALERT_ACCOUNT_ENTRY_USD??50),
 maxModeledPoolImpactPct:Number(process.env.FIRST_ALERT_ACCOUNT_MAX_MODELED_IMPACT_PCT??10)
};
if(!Number.isFinite(firstAlertAccountRules.startingCashUsd)||
 firstAlertAccountRules.startingCashUsd<=0||
 !Number.isFinite(firstAlertAccountRules.stakeUsd)||
 firstAlertAccountRules.stakeUsd!==50||
 firstAlertAccountRules.stakeUsd>firstAlertAccountRules.startingCashUsd||
 !Number.isFinite(firstAlertAccountRules.maxModeledPoolImpactPct)||
 firstAlertAccountRules.maxModeledPoolImpactPct<=0||
 firstAlertAccountRules.maxModeledPoolImpactPct>100)
 throw Error('Invalid First Alert account: requires positive balance, $50 entries and 0-100% impact limit');
// Restore pre-PR23 First Alert. Historical Sniper positions retain their
// persisted ruleSnapshot; NEW positions never use Sniper despite stale .env.
const firstAlertRules={...DEFAULT_FIRST_ALERT_RULES,
 enabled:process.env.FIRST_ALERT_PAPER_ENABLED!=='0',
 stakeUsd:firstAlertAccountRules.enabled?firstAlertAccountRules.stakeUsd:
  Number(process.env.FIRST_ALERT_PAPER_STAKE_USD??paperRules.stakeUsd),
 sniperEnabled:false,
 maxFundedModeledImpactPct:firstAlertAccountRules.maxModeledPoolImpactPct,
 entrySlippageBps:paperRules.entrySlippageBps,
 exitSlippageBps:paperRules.exitSlippageBps,
 feeBpsPerSide:paperRules.feeBpsPerSide,
 quoteMaxAgeMs:paperRules.quoteMaxAgeMs,
 maxEntryWaitMs:Number(process.env.FIRST_ALERT_ENTRY_TIMEOUT_MS??10000)
};
if(!Number.isFinite(firstAlertRules.stakeUsd)||firstAlertRules.stakeUsd<=0||
 !Number.isFinite(firstAlertRules.maxEntryWaitMs)||firstAlertRules.maxEntryWaitMs<100||
 firstAlertRules.maxEntryWaitMs>300000)
 throw Error('Invalid FIRST_ALERT strategy settings');
// Independent forward-only A/B paper experiment; no original strategy changes.
const firstAlertStudyRules={
 enabled:firstAlertRules.enabled&&process.env.FIRST_ALERT_STUDY_ENABLED!=='0',
 startingCashUsd:1000,stakeUsd:firstAlertAccountRules.stakeUsd,
 maxChasePct:Number(process.env.FIRST_ALERT_STUDY_MAX_CHASE_PCT??0.05),
 minPreviousNameWins:1,
 creatorLossVetoMin:Number(process.env.FIRST_ALERT_STUDY_CREATOR_LOSS_VETO_MIN??2)
};
// Independent selective experiment; legacy First Alert remains untouched.
const selectiveRules={...DEFAULT_SELECTIVE_FIRST_ALERT_RULES,
 enabled:firstAlertRules.enabled&&process.env.SELECTIVE_FIRST_ALERT_ENABLED!=='0',
 stakeUsd:Number(process.env.SELECTIVE_FIRST_ALERT_STAKE_USD??100),
 minBuySol3s:Number(process.env.SELECTIVE_FIRST_ALERT_MIN_BUY_SOL_3S??.75),
 maxSpikePct3s:Number(process.env.SELECTIVE_FIRST_ALERT_MAX_SPIKE_PCT_3S??.80),
 maxEntryChasePct:Number(process.env.SELECTIVE_FIRST_ALERT_MAX_CHASE_PCT??.12),
 maxEntryWaitMs:Number(process.env.SELECTIVE_FIRST_ALERT_ENTRY_TIMEOUT_MS??5000),
 hardStopPct:Number(process.env.SELECTIVE_FIRST_ALERT_HARD_STOP_PCT??.05),
 profitArmPct:Number(process.env.SELECTIVE_FIRST_ALERT_PROFIT_ARM_PCT??.12),
 trailingStopPct:Number(process.env.SELECTIVE_FIRST_ALERT_TRAIL_PCT??.08),
 maxHoldMs:Number(process.env.SELECTIVE_FIRST_ALERT_MAX_HOLD_MS??45000),
 softReviewMs:Number(process.env.SELECTIVE_FIRST_ALERT_SOFT_REVIEW_MS??8000),
 softMinBuySol3s:Number(process.env.SELECTIVE_FIRST_ALERT_SOFT_MIN_BUY_3S??.25),
 quoteMaxAgeMs:firstAlertRules.quoteMaxAgeMs,
 entrySlippageBps:firstAlertRules.entrySlippageBps,
 exitSlippageBps:firstAlertRules.exitSlippageBps,
 feeBpsPerSide:firstAlertRules.feeBpsPerSide
};
if(!Object.entries(selectiveRules).every(([k,v])=>
 k==='enabled'||Number.isFinite(v))||
 selectiveRules.stakeUsd<=0||selectiveRules.minBuySol3s<=0||
 selectiveRules.maxSpikePct3s<=0||selectiveRules.maxSpikePct3s>=5||
 selectiveRules.maxEntryChasePct<=0||selectiveRules.maxEntryChasePct>=1||
 selectiveRules.hardStopPct<=0||selectiveRules.hardStopPct>=1||
 selectiveRules.profitArmPct<=0||selectiveRules.profitArmPct>=3||
 selectiveRules.trailingStopPct<=0||selectiveRules.trailingStopPct>=1||
 selectiveRules.maxEntryWaitMs<100||selectiveRules.maxEntryWaitMs>300000||
 selectiveRules.maxHoldMs<1000||selectiveRules.maxHoldMs>3600000||
 selectiveRules.softReviewMs<0||selectiveRules.softMinBuySol3s<0)
 throw Error('Invalid SELECTIVE_FIRST_ALERT settings');
// 2.1 runs alongside unchanged original First Alert and unchanged 2.0.
const v21AccountRules={...DEFAULT_V21_ACCOUNT_RULES,
 startingCashUsd:Number(process.env.PAPER_ACCOUNT_STARTING_USD??1000),
 stakeUsd:Number(process.env.PAPER_ACCOUNT_ENTRY_USD??50)
};
if(!(v21AccountRules.startingCashUsd>0&&v21AccountRules.stakeUsd>0&&
 v21AccountRules.stakeUsd<=v21AccountRules.startingCashUsd))
 throw Error('Invalid $1,000 paper account / $50 entry settings');
const v21Rules={...DEFAULT_SELECTIVE_V21_RULES,
 enabled:firstAlertRules.enabled&&process.env.SELECTIVE_V21_ENABLED!=='0',
 // Restore the original 2.1 profile from before the later experiments.
 // Ignore old .env flags that may still say =1 for early/continuation.
 // Previously OPEN positions retain their saved execution/exit rules.
 continuationEnabled:false,
 earlyEnabled:false,
 earlyMinFdvUsd:Number(process.env.SELECTIVE_V21_EARLY_MIN_FDV_USD??3000),
 earlyMaxFdvUsd:Number(process.env.SELECTIVE_V21_EARLY_MAX_FDV_USD??6000),
 earlySignalWindowMs:Number(process.env.SELECTIVE_V21_EARLY_SIGNAL_WINDOW_MS??20000),
 earlyMaxWaitMs:Number(process.env.SELECTIVE_V21_EARLY_MAX_WAIT_MS??12000),
 earlyMinBuySol3s:Number(process.env.SELECTIVE_V21_EARLY_MIN_BUY_SOL_3S??.75),
 earlyMinNetSol3s:Number(process.env.SELECTIVE_V21_EARLY_MIN_NET_SOL_3S??.35),
 earlyMinBuys3s:Number(process.env.SELECTIVE_V21_EARLY_MIN_BUYS_3S??3),
 earlyMinBuyers3s:Number(process.env.SELECTIVE_V21_EARLY_MIN_BUYERS_3S??2),
 earlyMaxSellBuyRatio:Number(process.env.SELECTIVE_V21_EARLY_MAX_SELL_BUY_RATIO??.4),
 earlyMaxWalletShare:Number(process.env.SELECTIVE_V21_EARLY_MAX_WALLET_SHARE??.8),
 earlyMaxSpikePct3s:Number(process.env.SELECTIVE_V21_EARLY_MAX_SPIKE_PCT_3S??.70),
 earlyMinQuality:Number(process.env.SELECTIVE_V21_EARLY_MIN_QUALITY??58),
 earlyMaxChasePct:Number(process.env.SELECTIVE_V21_EARLY_MAX_CHASE_PCT??.45),
 earlyConfirmSpacingMs:Number(process.env.SELECTIVE_V21_EARLY_CONFIRM_SPACING_MS??180),
 stakeUsd:v21AccountRules.stakeUsd,
 minBuySol3s:Number(process.env.SELECTIVE_V21_MIN_BUY_SOL_3S??.75),
 minimumQualityScore:Number(process.env.SELECTIVE_V21_MIN_QUALITY_SCORE??60),
 directWindowMs:Number(process.env.SELECTIVE_V21_DIRECT_WINDOW_MS??5000),
 recoveryWindowMs:Number(process.env.SELECTIVE_V21_RECOVERY_WINDOW_MS??25000),
 // Deliberately no new late-continuation entries in the early-scout release.
 continuationMinFdvUsd:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_FDV_USD??8000),
 continuationMaxFdvUsd:Number(process.env.SELECTIVE_V21_CONTINUATION_MAX_FDV_USD??11000),
 continuationWindowMs:Number(process.env.SELECTIVE_V21_CONTINUATION_WINDOW_MS??25000),
 continuationMinBuySol3s:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_BUY_SOL_3S??1.5),
 continuationMinNetBuySol3s:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_NET_BUY_SOL_3S??0.8),
 continuationMinBuys3s:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_BUYS_3S??4),
 continuationMinBuyers3s:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_BUYERS_3S??3),
 continuationMaxSellBuyRatio:Number(process.env.SELECTIVE_V21_CONTINUATION_MAX_SELL_BUY_RATIO??.35),
 continuationMaxWalletShare:Number(process.env.SELECTIVE_V21_CONTINUATION_MAX_WALLET_SHARE??.80),
 continuationMinAdjustedQuality:Number(process.env.SELECTIVE_V21_CONTINUATION_MIN_QUALITY??65),
 continuationConfirmSpacingMs:Number(process.env.SELECTIVE_V21_CONTINUATION_CONFIRM_SPACING_MS??120),
 hardStopPct:Number(process.env.SELECTIVE_V21_HARD_STOP_PCT??.05),
 firstProfitPct:Number(process.env.SELECTIVE_V21_FIRST_PROFIT_PCT??.20),
 firstProfitFraction:Number(process.env.SELECTIVE_V21_FIRST_PROFIT_FRACTION??.50),
 quoteMaxAgeMs:firstAlertRules.quoteMaxAgeMs,
 entrySlippageBps:firstAlertRules.entrySlippageBps,
 exitSlippageBps:firstAlertRules.exitSlippageBps,
 feeBpsPerSide:firstAlertRules.feeBpsPerSide
};
if(!Object.entries(v21Rules).every(([k,v])=>['enabled','continuationEnabled','earlyEnabled'].includes(k)||Number.isFinite(v))||
 v21Rules.minimumQualityScore<0||v21Rules.minimumQualityScore>100||
 v21Rules.directWindowMs<1000||v21Rules.recoveryWindowMs<v21Rules.directWindowMs||
 v21Rules.recoveryWindowMs>300000||v21Rules.minBuySol3s<=0||
 v21Rules.firstProfitFraction<=0||v21Rules.firstProfitFraction>=1||
 v21Rules.hardStopPct<=0||v21Rules.hardStopPct>=1||
 v21Rules.continuationMinFdvUsd<1000||
 v21Rules.continuationMaxFdvUsd<=v21Rules.continuationMinFdvUsd||
 v21Rules.continuationMaxFdvUsd>25000||
 v21Rules.continuationWindowMs<1000||
 v21Rules.continuationWindowMs>v21Rules.recoveryWindowMs||
 v21Rules.continuationMinBuySol3s<=v21Rules.minBuySol3s||
 v21Rules.continuationMinNetBuySol3s<=v21Rules.minNetBuySol3s||
 !Number.isSafeInteger(v21Rules.continuationMinBuys3s)||
 v21Rules.continuationMinBuys3s<2||
 !Number.isSafeInteger(v21Rules.continuationMinBuyers3s)||
 v21Rules.continuationMinBuyers3s<2||
 v21Rules.continuationMaxSellBuyRatio<=0||
 v21Rules.continuationMaxSellBuyRatio>1||
 v21Rules.continuationMaxWalletShare<=0||
 v21Rules.continuationMaxWalletShare>1||
 v21Rules.continuationMinAdjustedQuality<0||
 v21Rules.continuationMinAdjustedQuality>100||
 v21Rules.continuationConfirmSpacingMs<1||
 v21Rules.continuationConfirmSpacingMs>=v21Rules.minimumConfirmSpacingMs||
 v21Rules.earlyMinFdvUsd<1000||v21Rules.earlyMaxFdvUsd<=v21Rules.earlyMinFdvUsd||
 v21Rules.earlyMaxFdvUsd>10000||
 v21Rules.earlySignalWindowMs<1000||v21Rules.earlySignalWindowMs>60000||
 v21Rules.earlyMaxWaitMs<1000||v21Rules.earlyMaxWaitMs>v21Rules.recoveryWindowMs||
 v21Rules.earlyMinBuySol3s<=0||v21Rules.earlyMinNetSol3s<=0||
 v21Rules.earlyMaxSellBuyRatio<=0||v21Rules.earlyMaxSellBuyRatio>1||
 v21Rules.earlyMaxWalletShare<=0||v21Rules.earlyMaxWalletShare>1||
 v21Rules.earlyMaxSpikePct3s<=0||v21Rules.earlyMaxSpikePct3s>2||
 v21Rules.earlyMinQuality<0||v21Rules.earlyMinQuality>100||
 v21Rules.earlyMaxChasePct<0||v21Rules.earlyMaxChasePct>1||
 !Number.isSafeInteger(v21Rules.earlyMinBuys3s)||v21Rules.earlyMinBuys3s<2||
 !Number.isSafeInteger(v21Rules.earlyMinBuyers3s)||v21Rules.earlyMinBuyers3s<2||
 v21Rules.earlyConfirmSpacingMs<1||
 v21Rules.earlyConfirmSpacingMs>=v21Rules.minimumConfirmSpacingMs)
 throw Error('Invalid SELECTIVE_V21 strategy settings');
const firstRunnerRules={...DEFAULT_FIRST_RUNNER_RULES,
 enabled:!focusEnabled&&process.env.FIRST_RUNNER_ENABLED!=='0',
 stakeUsd:Number(process.env.FIRST_RUNNER_STAKE_USD??paperRules.stakeUsd),
 entrySlippageBps:paperRules.entrySlippageBps,
 exitSlippageBps:paperRules.exitSlippageBps,
 feeBpsPerSide:paperRules.feeBpsPerSide,
 quoteMaxAgeMs:paperRules.quoteMaxAgeMs,
 maxEntryWaitMs:Number(process.env.FIRST_RUNNER_ENTRY_TIMEOUT_MS??10000)
};
if(!Number.isFinite(firstRunnerRules.stakeUsd)||firstRunnerRules.stakeUsd<=0||
 !Number.isFinite(firstRunnerRules.maxEntryWaitMs)||
 firstRunnerRules.maxEntryWaitMs<100||firstRunnerRules.maxEntryWaitMs>300000)
 throw Error('Invalid First Runner paper settings');
const earlyCapRules={...DEFAULT_EARLY_CAP_RULES,
 enabled:false, // Retired: never re-enable from stale .env.
 stakeUsd:Number(process.env.EARLY_CAP_STAKE_USD??paperRules.stakeUsd),
 entryMinUsd:focusEnabled?focusEntryMinUsd:Number(process.env.EARLY_CAP_ENTRY_MIN_USD??3000),
 entryMaxUsd:focusEnabled?focusEntryMaxUsd:Number(process.env.EARLY_CAP_ENTRY_MAX_USD??4000),
 targetUsd:Number(process.env.EARLY_CAP_TARGET_USD??8000),
 hardStopPct:Number(process.env.EARLY_CAP_HARD_STOP_PCT??0.15),
 maxEntryWaitMs:Number(process.env.EARLY_CAP_ENTRY_TIMEOUT_MS??10000),
 absoluteMaxHoldMs:Number(process.env.EARLY_CAP_MAX_HOLD_MS??120000),
 quoteMaxAgeMs:paperRules.quoteMaxAgeMs,
 entrySlippageBps:paperRules.entrySlippageBps,
 exitSlippageBps:paperRules.exitSlippageBps,feeBpsPerSide:paperRules.feeBpsPerSide
};
if(earlyCapRules.enabled&&(!Number.isFinite(earlyCapRules.stakeUsd)||earlyCapRules.stakeUsd<=0||
 !(earlyCapRules.entryMinUsd>0&&earlyCapRules.entryMaxUsd>earlyCapRules.entryMinUsd&&
 earlyCapRules.targetUsd>earlyCapRules.entryMaxUsd&&
 earlyCapRules.hardStopPct>0&&earlyCapRules.hardStopPct<1&&
 earlyCapRules.maxEntryWaitMs>=100&&earlyCapRules.maxEntryWaitMs<=300000&&
 earlyCapRules.absoluteMaxHoldMs>=1000&&earlyCapRules.absoluteMaxHoldMs<=3600000)))
 throw Error('Invalid Early Cap Sniper configuration');
const runnerHoldRules={...DEFAULT_RUNNER_HOLD_RULES,
 enabled:process.env.RUNNER_HOLD_ENABLED!=='0'&&firstAlertRules.enabled,
 hardStopPct:Number(process.env.RUNNER_HOLD_HARD_STOP_PCT??0.12),
 trailArmGainPct:Number(process.env.RUNNER_HOLD_TRAIL_ARM_GAIN_PCT??0.20),
 trailingStopPct:Number(process.env.RUNNER_HOLD_TRAILING_STOP_PCT??0.15),
 significantSellSol:Number(process.env.RUNNER_HOLD_SIGNIFICANT_SELL_SOL??0.4),
 flowSellSol3s:Number(process.env.RUNNER_HOLD_FLOW_SELL_SOL_3S??0.8),
 flowSellDominance:Number(process.env.RUNNER_HOLD_FLOW_SELL_DOMINANCE??1.5),
 softTimeMs:Number(process.env.RUNNER_HOLD_SOFT_TIME_MS??45000),
 softTimeMinGainPct:Number(process.env.RUNNER_HOLD_SOFT_TIME_MIN_GAIN_PCT??0.08),
 absoluteMaxHoldMs:Number(process.env.RUNNER_HOLD_ABSOLUTE_MAX_HOLD_MS??90000),
 quoteMaxAgeMs:firstAlertRules.quoteMaxAgeMs,
 exitSlippageBps:firstAlertRules.exitSlippageBps,
 feeBpsPerSide:firstAlertRules.feeBpsPerSide
};
if(Object.entries(runnerHoldRules).some(([key,value])=>
 key!=='enabled'&&(!Number.isFinite(value)||value<0))||
 runnerHoldRules.hardStopPct>=1||runnerHoldRules.trailingStopPct>=1||
 runnerHoldRules.flowSellDominance<1||
 runnerHoldRules.absoluteMaxHoldMs<runnerHoldRules.softTimeMs||
 runnerHoldRules.significantSellSol<=0||runnerHoldRules.flowSellSol3s<=0)
 throw Error('Invalid Runner Hold settings');
const shadowRules={...paperRules,
 shadowEarlyExitFromMs:Number(process.env.PAPER_SHADOW_EARLIEST_MS??10000),
 shadowEarlyExitUntilMs:Number(process.env.PAPER_SHADOW_LATEST_MS??25000),
 shadowEarlyExitSamples:Number(process.env.PAPER_SHADOW_MIN_SAMPLES??2),
 shadowEarlyExitSpacingMs:Number(process.env.PAPER_SHADOW_SAMPLE_SPACING_MS??1500),
 shadowEarlyExitMaxBuySol3s:Number(process.env.PAPER_SHADOW_MAX_BUY_SOL_3S??0.30),
 shadowEarlyExitFadeRatio:Number(process.env.PAPER_SHADOW_FADE_RATIO??0.45),
 shadowEarlyExitMaxPeakGainPct:Number(process.env.PAPER_SHADOW_MAX_PEAK_GAIN_PCT??0.06)
};
if(!Number.isFinite(shadowRules.shadowEarlyExitFromMs)||shadowRules.shadowEarlyExitFromMs<0||
 !Number.isFinite(shadowRules.shadowEarlyExitUntilMs)||
 shadowRules.shadowEarlyExitUntilMs<=shadowRules.shadowEarlyExitFromMs||
 !Number.isInteger(shadowRules.shadowEarlyExitSamples)||shadowRules.shadowEarlyExitSamples<2||
 !Number.isFinite(shadowRules.shadowEarlyExitSpacingMs)||shadowRules.shadowEarlyExitSpacingMs<100||
 !Number.isFinite(shadowRules.shadowEarlyExitMaxBuySol3s)||shadowRules.shadowEarlyExitMaxBuySol3s<0||
 !Number.isFinite(shadowRules.shadowEarlyExitFadeRatio)||shadowRules.shadowEarlyExitFadeRatio<0||
 shadowRules.shadowEarlyExitFadeRatio>1||
 !Number.isFinite(shadowRules.shadowEarlyExitMaxPeakGainPct)||
 shadowRules.shadowEarlyExitMaxPeakGainPct<0||shadowRules.shadowEarlyExitMaxPeakGainPct>1)
 throw Error('Invalid shadow momentum failure configuration');
for(const key of ['stakeUsd','entryMinUsd','entryMaxUsd','firstTargetUsd',
 'finalTargetUsd','firstTakeFraction','entrySlippageBps','exitSlippageBps','feeBpsPerSide','maxHoldMs','absoluteMaxHoldMs','minSignalConfirmMs','maxEntryWaitMs','minPreviousBuySol3s','postTakeProfitTrailPct','fastConfirmMs','fastMinBuySol5s','fastBuySellRatio5s','fastMaxConcentration','exitExecutionDelayMs']){
 if(!Number.isFinite(paperRules[key])||paperRules[key]<0)
  throw Error('Invalid paper configuration '+key);
}
if(!paperRules.stakeUsd||!paperRules.entryMinUsd||
 paperRules.entryMinUsd>=paperRules.entryMaxUsd||
 paperRules.entryMaxUsd>=paperRules.firstTargetUsd||
 paperRules.firstTargetUsd>=paperRules.finalTargetUsd||
 paperRules.firstTakeFraction<=0||paperRules.firstTakeFraction>=1)
 throw Error('Invalid paper FDV targets, stake or take-profit fraction');
const quota=Math.max(0,Number(process.env.PUMPDEV_TRADE_MESSAGE_QUOTA||50000));
const reserve=Math.max(0,Number(process.env.PUMPDEV_MESSAGE_RESERVE??1000));
const resetAt=process.env.PUMPDEV_CYCLE_RESET_AT||'2026-12-20T23:59:59Z';
const resetTimestamp=Date.parse(resetAt);
const items=new Map(),listeners=new Set(),active=new Set(),confirmed=new Set(),requestedAt=new Map();
const tradeDedup=new TradeDeduplicator();
const paperPath='.data/paper-positions.json',paperPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(paperPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions){
   if(typeof p?.mint==='string'&&['PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    paperPositions.set(p.mint,migrateLegacyPaperPosition(p));
  }
}catch{}
const shadowPath='.data/shadow-positions.json',shadowPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(shadowPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions){
   if(typeof p?.mint==='string'&&['OPEN','PENDING_ENTRY','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    shadowPositions.set(p.mint,p);
  }
}catch{}
// An independent ledger: first watchlist alert => next observed trade proxy BUY.
// On first observed sell, or valuation below entry, queue exit for the next trade.
const firstAlertPath='.data/first-alert-positions.json',firstAlertPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(firstAlertPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions)
   if(typeof p?.mint==='string'&&
    ['PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    firstAlertPositions.set(p.mint,p);
}catch{}
let firstAlertSaveTimer=null;
function queueFirstAlertSave(){
 if(demo||firstAlertSaveTimer)return;
 firstAlertSaveTimer=setTimeout(()=>{firstAlertSaveTimer=null;saveFirstAlertPositions()},300);
 firstAlertSaveTimer.unref?.();
}
function saveFirstAlertPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=firstAlertPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...firstAlertPositions.values()]}));
  renameSync(temp,firstAlertPath);
 }catch(error){notice='First-alert position persistence error: '+String(error?.message||error).slice(0,120)}
}
// Brand-new independent paper cohorts; NEVER import prior completed trades
// without time-stamped name/creator evidence. Persist every signal snapshot.
const firstAlertStudyPath='.data/first-alert-filter-study.json';
let firstAlertStudy=new FirstAlertFilterStudy(firstAlertStudyRules);
let firstAlertStudyRestoreWarning=null;
if(!demo)try{
 const saved=JSON.parse(readFileSync(firstAlertStudyPath,'utf8'));
 firstAlertStudy=FirstAlertFilterStudy.restore(saved,firstAlertStudyRules);
}catch(error){
 if(error?.code!=='ENOENT'){
  firstAlertStudyRestoreWarning='First Alert study checkpoint invalid: '+
   String(error?.message||error).slice(0,120);
  // Fail closed instead of silently overwriting possibly recoverable history.
  firstAlertStudy.rules.enabled=false;
 }
}
let firstAlertStudySaveTimer=null;
function queueFirstAlertStudySave(){
 if(demo||!firstAlertStudy.rules.enabled||firstAlertStudySaveTimer)return;
 firstAlertStudySaveTimer=setTimeout(()=>{
  firstAlertStudySaveTimer=null;saveFirstAlertStudy();
 },300);
 firstAlertStudySaveTimer.unref?.();
}
function saveFirstAlertStudy(){
 if(demo||firstAlertStudyRestoreWarning)return;
 try{
  mkdirSync('.data',{recursive:true});
  const tmp=firstAlertStudyPath+'.tmp';
  writeFileSync(tmp,JSON.stringify(firstAlertStudy.serialize()));
  renameSync(tmp,firstAlertStudyPath);
 }catch(error){notice='First Alert study persistence error: '+
  String(error?.message||error).slice(0,120)}
}
// Independent selective ledger retains rejected candidate outcomes for audit.
const selectivePath='.data/selective-first-alert-positions.json',selectivePositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(selectivePath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions)
   if(typeof p?.mint==='string'&&
    ['PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    selectivePositions.set(p.mint,p);
}catch{}
let selectiveSaveTimer=null;
function queueSelectiveSave(){
 if(demo||selectiveSaveTimer)return;
 selectiveSaveTimer=setTimeout(()=>{selectiveSaveTimer=null;saveSelectivePositions()},300);
 selectiveSaveTimer.unref?.();
}
function saveSelectivePositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const tmp=selectivePath+'.tmp';
  writeFileSync(tmp,JSON.stringify({version:1,positions:[...selectivePositions.values()]}));
  renameSync(tmp,selectivePath);
 }catch(error){notice='Selective paper persistence error: '+String(error?.message||error).slice(0,100)}
}
// Dedicated v2.1 position ledger. Rebuilding paper account from these
// durable records avoids phantom spend/refunds after restart.
const v21Path='.data/selective-v21-positions.json',v21Positions=new Map();
if(!demo)try{
 const data=JSON.parse(readFileSync(v21Path,'utf8'));
 if(data.version===1&&Array.isArray(data.positions))
  for(const p of data.positions)if(typeof p?.mint==='string'&&
   ['WATCHING','PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
   v21Positions.set(p.mint,p);
}catch{}
let v21SaveTimer=null;
function saveV21Positions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const tmp=v21Path+'.tmp';
  writeFileSync(tmp,JSON.stringify({version:1,positions:[...v21Positions.values()]}));
  renameSync(tmp,v21Path);
 }catch(error){notice='2.1 ledger save error: '+String(error?.message||error).slice(0,100)}
}
function queueV21Save(){
 if(demo||v21SaveTimer)return;
 v21SaveTimer=setTimeout(()=>{v21SaveTimer=null;saveV21Positions()},300);
 v21SaveTimer.unref?.();
}
// Runner Hold never backfills previously observed First Alert entries.
const runnerHoldPath='.data/runner-hold-positions.json',runnerHoldPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(runnerHoldPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions)
   if(typeof p?.mint==='string'&&
    ['OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    runnerHoldPositions.set(p.mint,p);
}catch{}
// Separate First Runner ledger; no Entries alert, First Alert, or old runner history backfill.
const firstRunnerPath='.data/first-runner-positions.json',firstRunnerPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(firstRunnerPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions)
   if(typeof p?.mint==='string'&&
    ['PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    firstRunnerPositions.set(p.mint,p);
}catch{}
// Sixth independent paper experiment; old logs are never backfilled.
const earlyCapPath='.data/early-cap-positions.json',earlyCapPositions=new Map();
if(!demo)try{
 const saved=JSON.parse(readFileSync(earlyCapPath,'utf8'));
 if(saved.version===1&&Array.isArray(saved.positions))
  for(const p of saved.positions)
   if(typeof p?.mint==='string'&&
    ['PENDING_ENTRY','OPEN','CLOSED','CANCELLED','UNRESOLVED'].includes(p.status))
    earlyCapPositions.set(p.mint,p);
}catch{}
let earlyCapSaveTimer=null;
function queueEarlyCapSave(){
 if(demo||earlyCapSaveTimer)return;
 earlyCapSaveTimer=setTimeout(()=>{earlyCapSaveTimer=null;saveEarlyCapPositions()},300);
 earlyCapSaveTimer.unref?.();
}
function saveEarlyCapPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=earlyCapPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...earlyCapPositions.values()]}));
  renameSync(temp,earlyCapPath);
 }catch(error){notice='Early-cap persistence error: '+String(error?.message||error).slice(0,120)}
}
let firstRunnerSaveTimer=null;
function queueFirstRunnerSave(){
 if(demo||firstRunnerSaveTimer)return;
 firstRunnerSaveTimer=setTimeout(()=>{firstRunnerSaveTimer=null;saveFirstRunnerPositions()},300);
 firstRunnerSaveTimer.unref?.();
}
function saveFirstRunnerPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=firstRunnerPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...firstRunnerPositions.values()]}));
  renameSync(temp,firstRunnerPath);
 }catch(error){notice='First Runner persistence error: '+String(error?.message||error).slice(0,120)}
}
let runnerHoldSaveTimer=null;
function queueRunnerHoldSave(){
 if(demo||runnerHoldSaveTimer)return;
 runnerHoldSaveTimer=setTimeout(()=>{runnerHoldSaveTimer=null;saveRunnerHoldPositions()},300);
 runnerHoldSaveTimer.unref?.();
}
function saveRunnerHoldPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=runnerHoldPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...runnerHoldPositions.values()]}));
  renameSync(temp,runnerHoldPath);
 }catch(error){notice='Runner Hold persistence error: '+String(error?.message||error).slice(0,120)}
}
let shadowSaveTimer=null;
function queueShadowSave(){
 if(demo||shadowSaveTimer)return;
 shadowSaveTimer=setTimeout(()=>{shadowSaveTimer=null;saveShadowPositions()},300);
 shadowSaveTimer.unref?.();
}
function saveShadowPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=shadowPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...shadowPositions.values()]}));
  renameSync(temp,shadowPath);
 }catch(error){notice='Shadow position persistence error: '+String(error?.message||error).slice(0,120)}
}
let paperSaveTimer=null;
function queuePaperSave(){
 if(demo||paperSaveTimer)return;
 paperSaveTimer=setTimeout(()=>{paperSaveTimer=null;savePaperPositions()},300);
 paperSaveTimer.unref?.();
}
function savePaperPositions(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=paperPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,positions:[...paperPositions.values()]}));
  renameSync(temp,paperPath);
 }catch(error){notice='Paper position persistence error: '+String(error?.message||error).slice(0,120)}
}
function paperStats(){
 const all=[...paperPositions.values()],closed=all.filter(p=>p.status==='CLOSED');
 return {
  enabled:paperRules.enabled,syntheticDemo:demo,
  active:all.filter(p=>['OPEN','PENDING_ENTRY'].includes(p.status)).length,
  open:all.filter(p=>p.status==='OPEN').length,
  pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  closed:closed.length,cancelled:all.filter(p=>p.status==='CANCELLED').length,
  unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  closedWithPositiveProxy:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:Math.round(closed.reduce((n,p)=>n+(p.realizedProxyPnlUsd||0),0)*100)/100,
  executionQuality:summarizeExecutionCohort(all),
  stakeUsd:paperRules.stakeUsd,confirmationMs:paperRules.minSignalConfirmMs,
   fastVolume:{enabled:paperRules.fastVolumeEnabled,confirmationMs:paperRules.fastConfirmMs,
    minFiveSecondBuySol:paperRules.fastMinBuySol5s,minimumBuySellRatio:paperRules.fastBuySellRatio5s},
  entryRange:[paperRules.entryMinUsd,paperRules.entryMaxUsd],
  targetRange:[paperRules.firstTargetUsd,paperRules.finalTargetUsd],
  maxConcurrentPositions:maxPaperPositions,
  caveat:'Only simulated, observed-FDV-ratio proxy trades. No order book, route, executable fill or verified slippage.'
 }
}
const entriesPath='.data/entries.json',pinnedEntries=new Map(),dismissedEntries=new Set();
try{
 const data=JSON.parse(readFileSync(entriesPath,'utf8'));
 if(data.version===1){
  for(const record of Array.isArray(data.pins)?data.pins:[]){
   if(typeof record?.mint==='string'&&Number.isFinite(record.pinnedAt))
    pinnedEntries.set(record.mint,{mint:record.mint,pinnedAt:record.pinnedAt,
     name:safeName(record.name),symbol:safeName(record.symbol),firstSignal:record.firstSignal||null});
  }
  for(const mint of Array.isArray(data.dismissed)?data.dismissed:[]){
   if(typeof mint==='string'&&mint.length<=80)dismissedEntries.add(mint);
  }
 }
}catch{}
function safeName(s){return typeof s==='string'?s.slice(0,120):''}
function saveEntries(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const temp=entriesPath+'.tmp';
  writeFileSync(temp,JSON.stringify({version:1,pins:[...pinnedEntries.values()],
   dismissed:[...dismissedEntries]}));
  renameSync(temp,entriesPath);
 }catch(error){notice='Could not save entry watchlist: '+String(error?.message||error).slice(0,80)}
}
function isPinned(t){return pinnedEntries.has(t.mint)&&!dismissedEntries.has(t.mint)}
// Retire pins only when every recorded paper position is CLOSED or CANCELLED.
function autoRetireCompletedEntry(mint,at=Date.now()){
 if(!pinnedEntries.has(mint)||dismissedEntries.has(mint))return false;
 // Research variants must NEVER extend the existing subscription lifetime.
 // Only the original strategy ledgers decide when a watch is retired.
 const positions=[paperPositions,shadowPositions,firstAlertPositions,
  selectivePositions,v21Positions,runnerHoldPositions,firstRunnerPositions,
  earlyCapPositions].map(x=>x.get(mint));
 if(!canAutoRemoveEntry(positions))return false;
 // A study position that still needs trades becomes UNRESOLVED; without an
 // observed later tick, claiming a paper fill would be lookahead.
 let affectedStudy=false;
 for(const variant of FIRST_ALERT_STUDY_VARIANTS){
  const ledger=firstAlertStudy.positions[variant],p=ledger.get(mint);
  if(!p||!['OPEN','PENDING_ENTRY'].includes(p.status))continue;
  const update={...p,status:'UNRESOLVED',closedAt:at,
   reason:'ORIGINAL_MONITOR_RETIRED_BEFORE_STUDY_EXIT'};
  ledger.set(mint,update);affectedStudy=true;
  record({type:'first_alert_study_trade',strategy:'FIRST_ALERT_STUDY',
   variant,mint,at,action:'UNRESOLVED',status:'UNRESOLVED',
   reason:update.reason,paperOnly:true,researchOnly:true});
 }
 if(affectedStudy)saveFirstAlertStudy();
 const token=items.get(mint),prior=token?.stage;
 pinnedEntries.delete(mint);dismissedEntries.add(mint);
 if(token){
  token.entryDismissed=true;token.entryPinnedAt=null;
  token.stage='EXPIRED';token.decision=null;
  token.decisionReason='Paper trade completed or cancelled; removed from Entries';
  if(prior!=='EXPIRED')record({type:'stage_transition',mint,at,
   from:prior,to:'EXPIRED',reason:token.decisionReason});
 }
 record({type:'entry_dismiss',mint,at,reason:'paper_trade_finished',
  recordedStatuses:positions.filter(Boolean).map(p=>p.status),
  note:'Watchlist removal only; saved trades unchanged'});
 saveEntries();emit();
 return true;
}
// Focus mode protects only the three live experiments; archived mode remains
// available for reproducible old-run audits and regression checks.
const ledgers=()=>[
 ...(!focusEnabled?[
  {positions:paperPositions,tag:'paper_trade',save:savePaperPositions,key:'paperStatus'},
  {positions:shadowPositions,tag:'shadow_trade',save:saveShadowPositions,key:'shadowStatus'},
  {positions:firstRunnerPositions,tag:'first_runner_trade',save:saveFirstRunnerPositions,key:'firstRunnerStatus'}
 ]:[]),
 {positions:firstAlertPositions,tag:'first_alert_trade',save:saveFirstAlertPositions,key:'firstAlertStatus'},
 ...FIRST_ALERT_STUDY_VARIANTS.map(v=>({positions:firstAlertStudy.positions[v],
  tag:'first_alert_study_trade',save:saveFirstAlertStudy,key:null})),
 {positions:selectivePositions,tag:'selective_first_alert_trade',save:saveSelectivePositions,key:'selectiveFirstAlertStatus'},
 {positions:v21Positions,tag:'selective_v21_trade',save:saveV21Positions,key:'selectiveV21Status'},
 {positions:runnerHoldPositions,tag:'runner_hold_trade',save:saveRunnerHoldPositions,key:'runnerHoldStatus'},
 {positions:earlyCapPositions,tag:'early_cap_trade',save:saveEarlyCapPositions,key:'earlyCapStatus'}
];
function reconcileMonitoring(mint,change,at=Date.now(),reason=''){
 let altered=0;
 for(const {positions,save,key} of ledgers()){
  const old=positions.get(mint);
  if(!positionRequiresCoverage(old))continue;
  const {position,changed}=change(old,{at,reason});
  if(!changed)continue;
  positions.set(mint,position);save();altered++;
  const token=items.get(mint);if(token&&key)token[key]=position.status;
 }
 return altered;
}
function interruptMonitoring(mint,reason,at=Date.now()){
 return reconcileMonitoring(mint,interruptPositionCoverage,at,reason);
}
function resumeMonitoring(mint,at=Date.now()){
 return reconcileMonitoring(mint,confirmPositionCoverage,at);
}
function dismissStrategyPositions(mint,at=Date.now()){
 const changed=[];
 for(const {positions,tag,save,key} of ledgers()){
  const old=positions.get(mint);
  const transition=transitionPositionOnDismiss(old,{at,strategy:tag});
  if(!transition.changed)continue;
  positions.set(mint,transition.position);
  if(key&&items.has(mint))items.get(mint)[key]=transition.position.status;
  save();record(transition.event);changed.push(tag);
 }
 return changed;
}
const rejectionFile='.data/rejections.json',persistedRejections=new Map();
try{
 const existing=JSON.parse(readFileSync(rejectionFile,'utf8'));
 for(const x of Array.isArray(existing)?existing:[]){
  if(typeof x?.mint==='string'&&typeof x.reason==='string')persistedRejections.set(x.mint,x);
 }
}catch{}
function saveRejections(){
 try{
  mkdirSync('.data',{recursive:true});
  writeFileSync(rejectionFile,JSON.stringify([...persistedRejections.values()].slice(-5000)));
 }catch{}
}
let ws,connected=false,authed=false,retry=1000,launches=0,totalTrades=0,notice='';
let lastTradeMessageAt=null,lastLaunchMessageAt=null,launchesSinceLastTrade=0,
 feedFirstConfirmedAt=null,providerQuotaNotice=false,lastFeedStatus=null,lastFeedProbeAt=null;
let solUsd=Number(process.env.SOL_USD_PRICE)||null,solUsdTime=solUsd?Date.now():null,solUsdSource=solUsd?'manual':'unavailable';
let usage={cycleResetAt:resetAt,count:0,startedAt:new Date().toISOString()};
const usageFile='.data/usage.json';
try{
 const u=JSON.parse(readFileSync(usageFile,'utf8'));
 if(u.cycleResetAt===resetAt&&Number.isSafeInteger(u.count))usage={...usage,...u};
 else if(u.day&&Number.isSafeInteger(u.count)&&new Date(u.day).getTime()<=Date.now())usage.count=u.count; // migrate old local counter
}catch{}
function writeUsage(){
 try{mkdirSync('.data',{recursive:true});writeFileSync(usageFile,JSON.stringify(usage))}catch{}
}
let usageFlush=null;
function queueUsageWrite(){
 if(usageFlush)return;
 usageFlush=setTimeout(()=>{usageFlush=null;writeUsage()},350);
 usageFlush.unref?.();
}
function rollCycle(){
 if(Number.isFinite(resetTimestamp)&&Date.now()>=Date.parse(usage.cycleResetAt)){
  // Account reset date comes from the user's PumpDev profile, configured in .env.
  // Do not infer a different provider cycle based only on local start time.
  let next=new Date(usage.cycleResetAt);
  do{next.setUTCMonth(next.getUTCMonth()+1)}while(next.getTime()<=Date.now());
  usage={cycleResetAt:next.toISOString(),count:0,startedAt:new Date().toISOString()};
  writeUsage();
 }
}
function available(){
 rollCycle();
 return Math.max(0,quota-usage.count-reserve);
}
function countTradeMessage(){
 rollCycle();usage.count++;totalTrades++;queueUsageWrite();
 lastTradeMessageAt=Date.now();launchesSinceLastTrade=0;
 if(providerQuotaNotice)providerQuotaNotice=false; // Real received trades disprove continued delivery halt.
}
function feedHealth(now=Date.now()){
 return assessTradeFeed({
  now,demo,connected,authed,confirmed:confirmed.size,
  lastTradeAt:lastTradeMessageAt,firstConfirmedAt:feedFirstConfirmedAt,
  lastLaunchAt:lastLaunchMessageAt,launchesSinceTrade:launchesSinceLastTrade,
  localRemaining:available(),enforceLocalQuota,providerQuotaNotice,
  staleMs:feedStaleMs,minimumLaunches:feedMinimumLaunches
 });
}
function observeFeedState(now=Date.now()){
 const health=feedHealth(now);
 if(health.status!==lastFeedStatus){
  marketObservations.feed({at:now,status:health.status});
  record({type:'feed_health_transition',at:now,from:lastFeedStatus,
   to:health.status,source:health.source,reason:health.reason,
   lastTradeAt:health.lastTradeAt,lastLaunchAt:health.lastLaunchAt,
   launchesSinceTrade:health.launchesSinceTrade,quotaEstimateReached:health.quotaEstimateReached});
  lastFeedStatus=health.status;emit();
 }
 return health;
}
async function shutdown(){
 if(shuttingDown)return;
 try{
  writeUsage();saveSnapshot();saveEntries();savePaperPositions();saveShadowPositions();saveFirstAlertPositions();saveSelectivePositions();saveV21Positions();saveRunnerHoldPositions();saveFirstRunnerPositions();saveEarlyCapPositions();
  // Record loss of live observation explicitly and flush all pending journal rows.
  const at=Date.now();
  for(const t of items.values())if(t.tracking){
   marketObservations.coverage({mint:t.mint,at,kind:'GAP',
    reason:'collector_shutdown'});
   record({type:'coverage_gap',mint:t.mint,at,
    reason:'collector_shutdown',lastTradeAt:t.totals.lastObservedAt});
  }
  saveMarketObservations();
  saveMarketSentiment();
  saveFirstAlertStudy();
  saveDipDiscovery();
  saveRugRisk();
  saveDipStructure();
  saveDipEntryResearch();
  saveDipPaper();
  saveDipForward();saveOrganic();
  if(ws&&ws.readyState===1)ws.close();
  shuttingDown=true;
  const finalJournal=journal?await journal.close():null;
  if(finalJournal&&(finalJournal.queued||finalJournal.inflight||finalJournal.dropped||finalJournal.lastError)){
   console.error('Unflushed journal records or observed data gaps:',JSON.stringify(finalJournal));
   process.exit(1);
  }
  process.exit(0);
 }catch(error){
  console.error('Shutdown journal flush failed:',String(error?.message||error));
  process.exit(1);
 }
}
process.on('SIGINT',()=>{void shutdown()});
process.on('SIGTERM',()=>{void shutdown()});
const safe=(s,max=140)=>typeof s==='string'?s.slice(0,max):'';
let emitting=false;
function emit(){
 if(emitting)return;
 emitting=true;
 setTimeout(()=>{
  emitting=false;
  for(const res of listeners)try{res.write('data: {}\n\n')}catch{listeners.delete(res)}
 },180).unref?.();
}
function normalizeMetadataToken(x){
 const capSol=normalizeMarketCap(x),creator=safe(x.traderPublicKey||x.creator||x.creatorPublicKey,50);
 const previous=persistedRejections.get(x.mint);
 return {
  mint:x.mint,name:safe(x.name)||'Unnamed',symbol:safe(x.symbol)||'—',
  launched:Date.now(),description:'',image:null,links:{},
  metadata:'pending',metadataError:null,metadataSource:null,uri:safe(x.uri,600),
  trades:[],totals:createLedger(),evidence:[],capSol,initialCapSol:capSol,
  capObserved:capSol===null?null:Date.now(),peakCapSol:capSol,
  creator,creatorInitialBuySol:Number.isFinite(x.solAmount)?x.solAmount:null,
  stage:dismissedEntries.has(x.mint)?'EXPIRED':pinnedEntries.has(x.mint)?'ENTRY_WATCH':previous?'REJECTED':'QUEUED',
  decisionReason:dismissedEntries.has(x.mint)?'Manually dismissed from Entries':pinnedEntries.has(x.mint)?
   'Pinned entry restored; monitoring until manually dismissed':previous?.reason||'Queued for initial trade sample',
  entryPinnedAt:pinnedEntries.get(x.mint)?.pinnedAt??null,entryDismissed:dismissedEntries.has(x.mint),
  firstSignal:pinnedEntries.get(x.mint)?.firstSignal||null,
  startedTrackingAt:null,firstConfirmedAt:null,lastConfirmedAt:null,confirmationTimeouts:0,
  checkpointDone:[],intelligence:null,paperStatus:paperPositions.get(x.mint)?.status||null,
  shadowStatus:shadowPositions.get(x.mint)?.status||null,
  firstAlertStatus:firstAlertPositions.get(x.mint)?.status||null,
  selectiveFirstAlertStatus:selectivePositions.get(x.mint)?.status||null,
  selectiveV21Status:v21Positions.get(x.mint)?.status||null,
  runnerHoldStatus:runnerHoldPositions.get(x.mint)?.status||null,
  firstRunnerStatus:firstRunnerPositions.get(x.mint)?.status||null,
  earlyCapStatus:earlyCapPositions.get(x.mint)?.status||null,
  paperDiagnostic:null,paperDiagnosticLogKey:null,paperDiagnosticLoggedAt:0,
  paperSeq:positionSequenceFloor(
   firstAlertPositions.get(x.mint),selectivePositions.get(x.mint),v21Positions.get(x.mint),paperPositions.get(x.mint),
   ...FIRST_ALERT_STUDY_VARIANTS.map(v=>firstAlertStudy.positions[v].get(x.mint)),
   shadowPositions.get(x.mint),runnerHoldPositions.get(x.mint),
   firstRunnerPositions.get(x.mint),earlyCapPositions.get(x.mint)),
  subscriptionAttempts:0,coverageGaps:0,lastCoverageInterruptedAt:null,
  lastCoverageReason:null,retryAfter:0,decision:null,
  quoteMint:safe(x.quoteMint,60),tracking:false
 };
}
const metadataQueue=[];let metadataInflight=0;
function enqueueMetadata(t){
 if(!metadataUriAllowed(t.uri)&&!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t.mint)){
  t.metadata='unsupported';t.metadataError='Metadata URI unsupported and no valid mint for fallback';return;
 }
 if(metadataQueue.length>=140){
  const old=metadataQueue.pop();if(old){old.metadata='skipped';old.metadataError='Metadata queue full'}
 }
 metadataQueue.unshift(t);t.metadata='queued';drainMetadata();
}
function drainMetadata(){
 while(metadataInflight<8&&metadataQueue.length){
  const t=metadataQueue.shift();
  if(!items.has(t.mint))continue;
  metadataInflight++;t.metadata='loading';
  void loadTokenMetadata(t.uri,{mint:t.mint}).then(m=>{
   if(!items.has(t.mint))return;
   t.description=m.description||t.description;t.image=m.image||null;t.links=m.links||{};
   t.metadata=m.image?'loaded':'partial';t.metadataError=m.image?null:'No image in resolved metadata';
   t.metadataSource=m.metadataSource;
   record({type:'metadata_resolved',mint:t.mint,at:Date.now(),
    metadata:{description:t.description,image:t.image,links:t.links,source:t.metadataSource,
     status:t.metadata,error:t.metadataError}});
  }).catch(e=>{t.metadata='unavailable';t.metadataError=safe(String(e?.message||e),180);
   record({type:'metadata_resolved',mint:t.mint,at:Date.now(),
    metadata:{status:'unavailable',error:t.metadataError}})})
   .finally(()=>{metadataInflight--;emit();drainMetadata()});
 }
}
const snapshotFile='.data/observations.json';
function saveSnapshot(){
 if(demo)return;
 try{
  mkdirSync('.data',{recursive:true});
  const all=[...items.values()];
  const essential=all.filter(t=>isPinned(t)||t.shadowStatus==='OPEN'||
  ['OPEN','PENDING_ENTRY'].includes(t.paperStatus)||
   ['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus)||
   ['OPEN','PENDING_ENTRY'].includes(t.selectiveFirstAlertStatus)||
   ['WATCHING','PENDING_ENTRY','OPEN'].includes(t.selectiveV21Status)||t.runnerHoldStatus==='OPEN'||
   ['OPEN','PENDING_ENTRY'].includes(t.firstRunnerStatus)||
   ['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus));
  const essentialMints=new Set(essential.map(t=>t.mint));
  const selected=[...essential,...all.filter(t=>!essentialMints.has(t.mint)).slice(-240)];
  const tokens=selected.map(t=>({
   mint:t.mint,name:t.name,symbol:t.symbol,launched:t.launched,
   description:t.description,image:t.image,links:t.links,uri:t.uri,
   metadata:t.metadata,metadataError:t.metadataError,metadataSource:t.metadataSource,
   capSol:t.capSol,initialCapSol:t.initialCapSol,capObserved:t.capObserved,peakCapSol:t.peakCapSol,
   firstObservedFdvUsd:t.firstObservedFdvUsd??null,peakObservedFdvUsd:t.peakObservedFdvUsd??null,
   observedTenKCrossedAt:t.observedTenKCrossedAt??null,
   firstConfirmedAt:t.firstConfirmedAt,lastConfirmedAt:t.lastConfirmedAt,
   confirmationTimeouts:t.confirmationTimeouts,subscriptionAttempts:t.subscriptionAttempts,
   coverageGaps:t.coverageGaps,lastCoverageInterruptedAt:t.lastCoverageInterruptedAt,
   lastCoverageReason:t.lastCoverageReason,firstSignal:t.firstSignal,checkpointDone:t.checkpointDone,
   paperSeq:t.paperSeq,
   paperDiagnostic:t.paperDiagnostic,
   intelligence:t.intelligence?{state:t.intelligence.state,reason:t.intelligence.reason,
    since:t.intelligence.since,lastChangeAt:t.intelligence.lastChangeAt,
    firstRunnerAt:t.intelligence.firstRunnerAt,firstExitWarningAt:t.intelligence.firstExitWarningAt,
    transitions:t.intelligence.transitions}:null,
   creator:t.creator,creatorInitialBuySol:t.creatorInitialBuySol,
   stage:t.stage,decisionReason:t.decisionReason,
   entryPinnedAt:t.entryPinnedAt,entryDismissed:!!t.entryDismissed,
   totals:saveLedger(t.totals)
  }));
  const temporary=snapshotFile+'.tmp';
  writeFileSync(temporary,JSON.stringify({version:1,launches,tokens}));
  renameSync(temporary,snapshotFile);
 }catch(error){if(!notice)notice='Could not persist trade observations: '+safe(String(error?.message||error),80)}
}
function restoreSnapshot(){
 if(demo)return;
 try{
  const snapshot=JSON.parse(readFileSync(snapshotFile,'utf8'));
  if(snapshot.version!==1||!Array.isArray(snapshot.tokens))return;
  for(const saved of snapshot.tokens){
   if(typeof saved?.mint!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(saved.mint))continue;
   if(!Number.isFinite(saved.launched)||saved.launched>Date.now())continue;
   const t=normalizeMetadataToken({
    mint:saved.mint,name:saved.name,symbol:saved.symbol,
    marketCapSol:Number.isFinite(saved.capSol)?saved.capSol:null,
    traderPublicKey:saved.creator,solAmount:saved.creatorInitialBuySol,
    uri:saved.uri
   });
   t.launched=saved.launched;
   t.description=safe(saved.description,2500);
   t.image=typeof saved.image==='string'?saved.image:null;
   t.links=saved.links&&typeof saved.links==='object'&&!Array.isArray(saved.links)?saved.links:{};
   t.metadata=safe(saved.metadata,35)||'partial';
   t.metadataSource=safe(saved.metadataSource,100)||null;
   t.metadataError=safe(saved.metadataError,220)||null;
   t.capObserved=Number.isFinite(saved.capObserved)?saved.capObserved:null;
   t.peakCapSol=Number.isFinite(saved.peakCapSol)?saved.peakCapSol:t.capSol;
   t.initialCapSol=Number.isFinite(saved.initialCapSol)?saved.initialCapSol:t.capSol;
   t.firstObservedFdvUsd=Number.isFinite(saved.firstObservedFdvUsd)?saved.firstObservedFdvUsd:null;
   t.peakObservedFdvUsd=Number.isFinite(saved.peakObservedFdvUsd)?saved.peakObservedFdvUsd:null;
   t.observedTenKCrossedAt=Number.isFinite(saved.observedTenKCrossedAt)?saved.observedTenKCrossedAt:null;
   t.lastObservedFdvUsd=null; // no inferred crossing between pre/post restart ticks
   t.firstConfirmedAt=Number.isFinite(saved.firstConfirmedAt)?saved.firstConfirmedAt:null;
   t.lastConfirmedAt=Number.isFinite(saved.lastConfirmedAt)?saved.lastConfirmedAt:null;
   t.confirmationTimeouts=Number.isSafeInteger(saved.confirmationTimeouts)?saved.confirmationTimeouts:0;
   t.subscriptionAttempts=Number.isSafeInteger(saved.subscriptionAttempts)?saved.subscriptionAttempts:0;
   t.coverageGaps=Number.isSafeInteger(saved.coverageGaps)?saved.coverageGaps:0;
   t.lastCoverageInterruptedAt=Number.isFinite(saved.lastCoverageInterruptedAt)?
    saved.lastCoverageInterruptedAt:null;
   t.lastCoverageReason=typeof saved.lastCoverageReason==='string'?
    saved.lastCoverageReason:null;
   t.paperDiagnostic=saved.paperDiagnostic&&typeof saved.paperDiagnostic==='object'?
    saved.paperDiagnostic:null;
   t.paperSeq=Math.max(Number.isSafeInteger(saved.paperSeq)?saved.paperSeq:0,
    positionSequenceFloor(firstAlertPositions.get(t.mint),selectivePositions.get(t.mint),v21Positions.get(t.mint),paperPositions.get(t.mint),
     shadowPositions.get(t.mint),runnerHoldPositions.get(t.mint),
     firstRunnerPositions.get(t.mint),earlyCapPositions.get(t.mint)));
   t.checkpointDone=Array.isArray(saved.checkpointDone)?
    saved.checkpointDone.filter(x=>[60000,300000,600000].includes(x)):[];
   t.totals=createLedger(saved.totals);
   t.trades=[];t.tracking=false;t.startedTrackingAt=null;t.decision=null;
   t.paperStatus=paperPositions.get(t.mint)?.status||null;
   t.shadowStatus=shadowPositions.get(t.mint)?.status||null;
   t.firstAlertStatus=firstAlertPositions.get(t.mint)?.status||null;
  t.selectiveFirstAlertStatus=selectivePositions.get(t.mint)?.status||null;
   t.selectiveV21Status=v21Positions.get(t.mint)?.status||null;
   t.runnerHoldStatus=runnerHoldPositions.get(t.mint)?.status||null;
   t.firstRunnerStatus=firstRunnerPositions.get(t.mint)?.status||null;
   t.earlyCapStatus=earlyCapPositions.get(t.mint)?.status||null;
   t.intelligence=saved.intelligence&&typeof saved.intelligence.state==='string'?
    saved.intelligence:null;
   const oldStage=String(saved.stage||'');
   t.entryPinnedAt=pinnedEntries.get(t.mint)?.pinnedAt??null;
   t.entryDismissed=dismissedEntries.has(t.mint);
   t.firstSignal=pinnedEntries.get(t.mint)?.firstSignal||saved.firstSignal||null;
   t.stage=t.entryDismissed?'EXPIRED':t.entryPinnedAt!==null?'ENTRY_WATCH':
    oldStage==='REJECTED'?'REJECTED':
    oldStage!=='EXPIRED'&&Date.now()-t.launched<300000?'QUEUED':'EXPIRED';
   t.decisionReason=t.entryDismissed?'Manually dismissed from Entries':
    t.entryPinnedAt!==null?'Pinned entry restored; reconnecting long-term trade subscription':
    t.stage==='QUEUED'?'Previous session totals restored; seeking a new live trade subscription':
    'Previous session totals restored; live observation has ended';
   items.set(t.mint,t);
  }
  if(Number.isSafeInteger(snapshot.launches))launches=Math.max(snapshot.launches,items.size);
 }catch(error){
  if(error?.code!=='ENOENT')notice='Trade history could not be restored: '+safe(String(error?.message||error),90);
 }
}
function create(event){
 if(!event||typeof event.mint!=='string'||event.mint.length<30||items.has(event.mint))return;
 const t=normalizeMetadataToken(event);items.set(t.mint,t);launches++;
 lastLaunchMessageAt=t.launched;launchesSinceLastTrade++;
 record(launchRecord(event,t.launched,solUsd));
 recordMarketEvents(marketObservations.launch({mint:t.mint,at:t.launched}));
 if(dipDiscovery.rules.enabled){
  dipDiscovery.launch({mint:t.mint,at:t.launched,name:t.name,
   symbol:t.symbol,creator:t.creator});
  queueDipDiscoverySave();
 }
 // Keep every pinned entry in memory even when the launch feed rotates.
 let loose=[...items.values()].filter(candidate=>!isPinned(candidate)&&
  !dipDiscovery.candidate(candidate.mint,Date.now())&&
  !['PENDING_ENTRY','OPEN'].includes(candidate.firstAlertStatus)&&
  !['PENDING_ENTRY','OPEN'].includes(candidate.selectiveFirstAlertStatus)&&
  !['WATCHING','PENDING_ENTRY','OPEN'].includes(candidate.selectiveV21Status)&&
  candidate.runnerHoldStatus!=='OPEN'&&
  !['PENDING_ENTRY','OPEN'].includes(candidate.earlyCapStatus)&&
  (focusEnabled||(!['PENDING_ENTRY','OPEN'].includes(candidate.paperStatus)&&
   candidate.shadowStatus!=='OPEN'&&
   !['PENDING_ENTRY','OPEN'].includes(candidate.firstRunnerStatus))));
 while(loose.length>240){const oldest=loose.shift();items.delete(oldest.mint)}
 if(!demo)enqueueMetadata(t);else t.metadata='demo';
 emit();
}
function send(method,keys){
 if(ws?.readyState===1)ws.send(JSON.stringify(keys?{method,keys}:{method}));
}
function updateSignal(t,now=Date.now()){
 const evaluation=evaluateIntelligence(t,now,solUsd,intelligenceRules);
 const previous=t.intelligence?.state??null;
 const next=transitionIntelligence(t.intelligence,evaluation,now,intelligenceRules);
 t.intelligence=next;
 if(next.changed){
  if(next.state==='POTENTIAL_RUNNER'&&
   !firstRunnerPositions.has(t.mint)&&!t.entryDismissed&&
   !feedHealth(now).newEntriesPaused){
   t.pendingFirstRunnerSignal={at:now,fdvUsd:evaluation.metrics?.fdvUsd??null,
    observedSequence:t.paperSeq??0};
  }
  record({type:'research_signal',mint:t.mint,at:now,
   signal:next.state,reason:next.reason,priorState:previous,
   evidence:evaluation.evidence,
   capSol:t.capSol,solUsd,
   coverage:{tracking:t.tracking,lastConfirmedAt:t.lastConfirmedAt,
    gaps:t.coverageGaps,firstConfirmedAt:t.firstConfirmedAt},
   researchOnly:true});
 }
 return next.changed;
}
const diagnosticSummaryMs=Number(process.env.PAPER_DIAGNOSTIC_SUMMARY_MS??60000);
if(!Number.isFinite(diagnosticSummaryMs)||diagnosticSummaryMs<5000||
 diagnosticSummaryMs>3600000)throw Error('Invalid PAPER_DIAGNOSTIC_SUMMARY_MS');
const diagnosticCounters={checks:0,unchanged:0,transitions:0};
let diagnosticSummaryAt=Date.now();
function writeDiagnosticSummary(now=Date.now()){
 if(now-diagnosticSummaryAt<diagnosticSummaryMs)return;
 if(diagnosticCounters.checks>0)record({
  type:'paper_diagnostic_summary',at:now,periodStartAt:diagnosticSummaryAt,
  periodMs:now-diagnosticSummaryAt,checked:diagnosticCounters.checks,
  suppressedUnchanged:diagnosticCounters.unchanged,
  materialTransitions:diagnosticCounters.transitions,
  note:'Change-only diagnostic events; unchanged periodic checks summarized without rewriting individual token diagnostics'
 });
 diagnosticCounters.checks=0;diagnosticCounters.unchanged=0;diagnosticCounters.transitions=0;
 diagnosticSummaryAt=now;
}
function updatePaperDiagnostic(t,x,now,capacityBlocked=false){
 if(!isPinned(t)||paperPositions.has(t.mint)||!paperRules.enabled)return;
 const assessment=paperEntryAssessment(x,paperRules);
 const status=capacityBlocked?'PAPER_CAPACITY_FULL':
  assessment.eligible?'ELIGIBLE_AWAITING_PAPER_TICK':'NO_QUALIFYING_PAPER_SETUP';
 const report={
  at:now,status,mode:assessment.mode||null,
  normalFailures:assessment.normalFailures.slice(0,18),
  fastFailures:assessment.fastFailures.slice(0,18),
  fdvUsd:x.fdvUsd,liveConfirmed:x.tracking===true,
  buySol5s:x.intelligence?.metrics?.buySol5s??null,
  sellSol5s:x.intelligence?.metrics?.sellSol5s??null,
  buyers3s:x.intelligence?.metrics?.uniqueBuyers3s??null,
  buyers5s:x.intelligence?.metrics?.uniqueBuyers5s??null,
  firstAlertAt:t.firstSignal?.at??null,
  note:'Snapshot of secondary entry checks; not proof of future performance or fraud.'
 };
 t.paperDiagnostic=report;
 const signature=status+'|'+assessment.mode+'|'+assessment.normalFailures.join(',')+'|'+
  assessment.fastFailures.join(',');
 diagnosticCounters.checks++;
 if(coalescePaperDiagnostic(t,signature,now)){
  diagnosticCounters.transitions++;
  record({type:'paper_entry_diagnostic',mint:t.mint,...report,at:now});
 }else diagnosticCounters.unchanged++;
}
function updatePaper(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,executionEvidence=null){
 if(!paperRules.enabled)return false;
 const prior=paperPositions.get(t.mint)||null;
 const capacityBlocked=!prior&&paperStats().active>=maxPaperPositions;
 if(!prior&&feedHealth(now).newEntriesPaused)return false;
 if(!legacyNewEntriesEnabled&&prior?.status!=='OPEN')return false;
 if(!prior&&!isNewTrade&&!isPinned(t))return false;
 const lastTrade=t.totals?.lastObservedAt??null;
 // Require a cap from the SAME observed trade for a paper fill.
 const candidateCap=isNewTrade?tradeCapSol:t.capSol;
 const quotedFdv=Number.isFinite(candidateCap)&&Number.isFinite(solUsd)&&solUsd>0?
  candidateCap*solUsd:null;
 const current={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd:quotedFdv,
  tracking:!!t.tracking,entryDismissed:!!t.entryDismissed,
  stage:t.stage,launchAt:t.launched,quoteAt:solUsdTime,
  lastTradeAt:lastTrade,intelligence:t.intelligence,
  executionEvidence:isNewTrade?executionEvidence:null
 };
 if(!prior){
  updatePaperDiagnostic(t,current,now,capacityBlocked);
  if(!isNewTrade||capacityBlocked)return false;
 }
 const {position,events,changed}=advancePaperLedger(paperPositions,current,
  {...paperRules,...(prior?.ruleSnapshot||{})});
 if(!position)return false;
 const shadow=advanceShadowLedger(shadowPositions,position,current,
  {...paperRules,...(prior?.ruleSnapshot||{}),
   shadowEarlyExitFromMs:shadowRules.shadowEarlyExitFromMs,
   shadowEarlyExitUntilMs:shadowRules.shadowEarlyExitUntilMs,
   shadowEarlyExitSamples:shadowRules.shadowEarlyExitSamples,
   shadowEarlyExitSpacingMs:shadowRules.shadowEarlyExitSpacingMs,
   shadowEarlyExitMaxBuySol3s:shadowRules.shadowEarlyExitMaxBuySol3s,
   shadowEarlyExitFadeRatio:shadowRules.shadowEarlyExitFadeRatio,
   shadowEarlyExitMaxPeakGainPct:shadowRules.shadowEarlyExitMaxPeakGainPct},{
   enabled:shadowEnabled,openedOnThisTick:events.some(e=>e.action==='OPEN')
  });
 if(shadow.changed){
  t.shadowStatus=shadow.position?.status||null;
  if(shadow.events.length)saveShadowPositions();
  else queueShadowSave();
 }
 for(const event of shadow.events)record(event);
 if(changed){
  t.paperStatus=position.status;
  if(!events.length)queuePaperSave();
 }
 if(events.length){
  for(const event of events)record(event);
  // The first actual simulated fill promotes a verified early runner into the
  // durable Entries watchlist. The paper trade can close; the Entry remains pinned.
  if(events.some(event=>event.action==='OPEN')&&!isPinned(t)&&!t.entryDismissed){
   const oldStage=t.stage;
   t.entryPinnedAt=now;
   t.firstSignal={at:now,setupType:position.route==='FAST_VOLUME'?'FAST_PAPER_ENTRY':'STANDARD_PAPER_ENTRY',
    capUsd:position.entryFdvUsd,capSol:t.capSol,
    firstRunnerAt:t.intelligence?.firstRunnerAt??position.signalAt,
    signalAt:position.signalAt,
    buySol15s:t.decision?.flow?.['15s']?.buySol??null,
    buyers15s:t.decision?.flow?.['15s']?.buyers??null,
    flowStrength:t.decision?.strength??null,
    firstConfirmedAt:t.firstConfirmedAt,
    launchObservationDelayMs:t.firstConfirmedAt===null?null:
     Math.max(0,t.firstConfirmedAt-t.launched)};
   t.stage='ENTRY_WATCH';
   t.decisionReason='Paper-qualified '+(position.route==='FAST_VOLUME'?'fast-volume':'standard')+' entry: pinned until manually dismissed';
   pinnedEntries.set(t.mint,{mint:t.mint,pinnedAt:now,name:t.name,symbol:t.symbol,
    firstSignal:t.firstSignal});
   record({type:'entry_signal',mint:t.mint,at:now,signal:{...t.firstSignal},
    source:position.route==='FAST_VOLUME'?'paper_fast_qualified':'paper_standard_qualified',
    paperRoute:position.route,researchOnly:true});
   if(oldStage!=='ENTRY_WATCH')
    record({type:'stage_transition',mint:t.mint,at:now,from:oldStage,
     to:'ENTRY_WATCH',reason:t.decisionReason});
   saveEntries();
   updateSignal(t,now);
  }
  savePaperPositions();
  emit();
  return true;
 }
 return false;
}
function updateFirstAlert(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,newAlert=false,executionEvidence=null){
 if(!firstAlertRules.enabled)return false;
 const prior=firstAlertPositions.get(t.mint)||null;
 if(!legacyNewEntriesEnabled&&prior?.status!=='OPEN')return false;
 if(!prior&&!newAlert)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const current={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tracking:!!t.tracking,coverageConfirmed:confirmed.has(t.mint),
  entryDismissed:!!t.entryDismissed,
  quoteAt:solUsdTime,executionEvidence:isNewTrade?executionEvidence:null
 };
 const funded=firstAlertAccountRules.enabled;
 const cash=firstAlertPaperAccount(firstAlertPositions,firstAlertAccountRules);
 const {position,events,changed}=advanceFirstAlertLedger(firstAlertPositions,current,
  prior?.ruleSnapshot||firstAlertRules,{
   newAlert,firstSignal:newAlert?t.firstSignal:null,
   fundingMode:funded?FIRST_ALERT_FUNDED_MODE:null,
   canFund:cash.canEnter,
   maxModeledPoolImpactPct:prior?.ruleSnapshot?.maxFundedModeledImpactPct??
    firstAlertRules.maxFundedModeledImpactPct});
 if(!position)return false;
 const stamped=newAlert&&position.alertAt===t.firstSignal?.at&&
  stampSentimentOnNewPosition(position,t.firstSignal);
 if(changed||stamped){
  t.firstAlertStatus=position.status;
  if(!events.length)queueFirstAlertSave();
 }
 if(events.length){
  for(const event of events)record(event);
  saveFirstAlertPositions();emit();
 }
 return changed||events.length>0;
}
function updateFirstAlertStudy(t,now=Date.now(),isNewTrade=false,
 tradeSide=null,tradeCapSol=null,newAlert=false,executionEvidence=null){
 // Existing study positions may still resolve; only new cohorts are paused.
 if(!firstAlertStudy.rules.enabled)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?
  cap*solUsd:null;
 const x={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tracking:!!t.tracking,coverageConfirmed:confirmed.has(t.mint),
  entryDismissed:!!t.entryDismissed,quoteAt:solUsdTime,
  executionEvidence:isNewTrade?executionEvidence:null
 };
 const changedResult=firstAlertStudy.step({
  x,newAlert:legacyNewEntriesEnabled&&newAlert,
  firstSignal:legacyNewEntriesEnabled&&newAlert?t.firstSignal:null,
  name:t.name,creator:t.creator,baseRules:firstAlertRules,
  maxModeledPoolImpactPct:firstAlertAccountRules.maxModeledPoolImpactPct
 });
 const baseline=firstAlertPositions.get(t.mint);
 const observedClose=firstAlertStudy.observeOriginalClose(baseline,{
  name:t.name,creator:t.creator
 });
 if(changedResult.changed||observedClose){
  if(changedResult.events.length){
   for(const event of changedResult.events)record(event);
   saveFirstAlertStudy();emit();
  }else queueFirstAlertStudySave();
 }
 return changedResult.changed||observedClose;
}
// Compare only already observed prices in the preceding 3s. This is an
// indicative FDV spike check, never a complete market-wide price history.
function observedSpikePct3s(t,now,capSol){
 if(!Number.isFinite(capSol)||capSol<=0)return null;
 const recent=t.trades.filter(q=>q.at>=now-3000&&q.at<=now&&
  Number.isFinite(q.capSol)&&q.capSol>0);
 const prior=recent.slice(0,-1); // final trade is the current observation
 if(!prior.length)return null;
 const low=Math.min(...prior.map(q=>q.capSol));
 return low>0?Math.max(0,capSol/low-1):null;
}
function updateSelectiveFirstAlert(t,now=Date.now(),isNewTrade=false,
 tradeSide=null,tradeCapSol=null,newAlert=false,executionEvidence=null){
 if(!selectiveRules.enabled)return false;
 const prior=selectivePositions.get(t.mint)||null;
 if(!legacyNewEntriesEnabled&&prior?.status!=='OPEN')return false;
 if(!prior&&!newAlert)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const x={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tracking:!!t.tracking,entryDismissed:!!t.entryDismissed,
  quoteAt:solUsdTime,executionEvidence:isNewTrade?executionEvidence:null,
  metrics:t.intelligence?.metrics??null,
  spikePct3s:observedSpikePct3s(t,now,cap)
 };
 const {position,events,changed}=advanceSelectiveFirstAlertLedger(
  selectivePositions,x,prior?.ruleSnapshot||selectiveRules,
  {newAlert,firstSignal:newAlert?t.firstSignal:null});
 if(!position)return false;
 const stamped=newAlert&&position.alertAt===t.firstSignal?.at&&
  stampSentimentOnNewPosition(position,t.firstSignal);
 if(changed||stamped){t.selectiveFirstAlertStatus=position.status;
  if(!events.length)queueSelectiveSave();}
 if(events.length){
  for(const e of events)record(e);
  saveSelectivePositions();emit();
 }
 return changed||events.length>0;
}
function updateSelectiveV21(t,now=Date.now(),isNewTrade=false,
 tradeSide=null,tradeCapSol=null,newAlert=false,executionEvidence=null,tradeSol=null){
 if(!v21Rules.enabled)return false;
 const prior=v21Positions.get(t.mint)||null;
 if(!legacyNewEntriesEnabled&&prior?.status!=='OPEN')return false;
 if(!prior&&!newAlert&&!isNewTrade)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const x={mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tradeSol:isNewTrade?tradeSol:null,tracking:!!t.tracking,
  feedHealthy:feedHealth(now).status==='HEALTHY',
  entryDismissed:!!t.entryDismissed,quoteAt:solUsdTime,
  executionEvidence:isNewTrade?executionEvidence:null,
  metrics:t.intelligence?.metrics??null,
  spikePct3s:observedSpikePct3s(t,now,cap),
  stage:t.stage,launchAt:t.launched,firstConfirmedAt:t.firstConfirmedAt,
  coverageGaps:t.coverageGaps,creatorSellCount:t.decision?.creator?.sells??null
 };
 // A 3K-6K candidate must be identified from THIS genuine observed trade,
 // before the first normal $6K-$10K First Alert even exists. We do not
 // change the normal First Alert or Selective 2.0 signal conditions.
 const earlyScout=v21Rules.earlyEnabled&&!prior&&!newAlert&&isNewTrade&&!t.firstSignal?
  assessV21EarlyScout(x,v21Rules):null;
 const earlySignal=earlyScout?.eligible===true;
 if(!prior&&!newAlert&&!earlySignal)return false;
 const signal=newAlert?t.firstSignal:earlySignal?{
  at:now,capUsd:fdvUsd,setupType:'EARLY_FLOW_SCOUT',
  alertSource:'INDEPENDENT_V21_EARLY_SCOUT',
  evidence:earlyScout.evidence,qualityScore:earlyScout.score,
  observedSequence:x.seq,
  sentimentAtSignal:captureSentimentAtSignal(marketSentiment.status(),now)
 }:null;
 const before=v21PaperAccount(v21Positions,v21AccountRules);
 const {position,events,changed}=advanceSelectiveV21Ledger(v21Positions,x,v21Rules,
  {newAlert:(!prior&&(newAlert||earlySignal)),firstSignal:signal,
   baselineAlert:!!prior&&newAlert,baselineSignal:newAlert?t.firstSignal:null,
   canFund:before.canEnter,restoreOriginalBaseline:true});
 if(!position)return false;
 // Historical EARLY_SCOUT candidates, if ever promoted to a new real
 // baseline First Alert, receive the NEW baseline-time snapshot only then.
 if(newAlert&&prior?.alertSource==='EARLY_SCOUT'&&
  position.alertSource==='FIRST_ALERT'&&position.alertAt===t.firstSignal?.at)
  delete position.sentimentAtSignal;
 const stamped=((!prior&&(newAlert||earlySignal))||newAlert)&&
  position.alertAt===signal?.at&&
  stampSentimentOnNewPosition(position,signal);
 if(changed||stamped){
  t.selectiveV21Status=position.status;
  if(!events.length)queueV21Save();
 }
 if(events.length){
  if(earlySignal)record({type:'selective_v21_early_scouter',mint:t.mint,at:now,
   action:'EARLY_CANDIDATE_ONLY',firstObservedFdvUsd:fdvUsd,
   observedSequence:x.seq,evidence:earlyScout.evidence,
   score:earlyScout.score,paperOnly:true,
   note:'First early scout observation is not a paper purchase; future BUY confirmations required'});
  for(const e of events)record(e);
  saveV21Positions();emit();
 }
 return changed||events.length>0;
}
function updateRunnerHold(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,executionEvidence=null,tradeSol=null){
 if(!runnerHoldRules.enabled)return false;
 const firstAlert=firstAlertPositions.get(t.mint)||null;
 const prior=runnerHoldPositions.get(t.mint)||null;
 if(!legacyNewEntriesEnabled&&prior?.status!=='OPEN')return false;
 if(!prior&&!(isNewTrade&&firstAlert?.status==='OPEN'&&
  firstAlert.entrySequence===(t.paperSeq??0)&&firstAlert.openedAt===now))return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const current={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tradeSol:isNewTrade?tradeSol:null,
  metrics:t.intelligence?.metrics??null,
  tracking:!!t.tracking,entryDismissed:!!t.entryDismissed,
  quoteAt:solUsdTime,executionEvidence:isNewTrade?executionEvidence:null
 };
 const {position,events,changed}=advanceRunnerHoldLedger(
  runnerHoldPositions,firstAlert,current,prior?.ruleSnapshot||runnerHoldRules,{
   openedFirstAlertOnThisTick:!prior&&isNewTrade&&firstAlert?.status==='OPEN'&&
    firstAlert.entrySequence===current.seq&&firstAlert.openedAt===now
  });
 if(!position)return false;
 if(changed){
  t.runnerHoldStatus=position.status;
  if(!events.length)queueRunnerHoldSave();
 }
 if(events.length){
  for(const e of events)record(e);
  saveRunnerHoldPositions();emit();
 }
 return changed||events.length>0;
}
function updateFirstRunner(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,executionEvidence=null){
 if(!firstRunnerRules.enabled)return false;
 const previous=firstRunnerPositions.get(t.mint)||null;
 if(!legacyNewEntriesEnabled&&previous?.status!=='OPEN')return false;
 const signal=t.pendingFirstRunnerSignal??null;
 if(!previous&&!signal)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const current={
  mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tracking:!!t.tracking,entryDismissed:!!t.entryDismissed,
  quoteAt:solUsdTime,executionEvidence:isNewTrade?executionEvidence:null
 };
 const {position,events,changed}=advanceFirstRunnerLedger(firstRunnerPositions,current,
  previous?.ruleSnapshot||firstRunnerRules,{newRunner:!previous&&!!signal,runnerSignal:signal});
 if(signal)t.pendingFirstRunnerSignal=null;
 if(!position)return false;
 if(changed){
  t.firstRunnerStatus=position.status;
  if(!events.length)queueFirstRunnerSave();
 }
 if(events.length){
  for(const event of events)record(event);
  saveFirstRunnerPositions();emit();
 }
 return changed||events.length>0;
}
function updateEarlyCap(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,executionEvidence=null){
 if(!earlyCapRules.enabled)return false;
 const prior=earlyCapPositions.get(t.mint)||null;
 if(!prior&&!isNewTrade)return false;
 const cap=isNewTrade?tradeCapSol:t.capSol;
 const fdvUsd=Number.isFinite(cap)&&Number.isFinite(solUsd)&&solUsd>0?cap*solUsd:null;
 const x={mint:t.mint,now,seq:t.paperSeq??0,isNewTrade,tradeSide,fdvUsd,
  tracking:!!t.tracking,entryDismissed:!!t.entryDismissed,
  intelligenceState:t.intelligence?.state??null,metrics:t.intelligence?.metrics??null,
  quoteAt:solUsdTime,executionEvidence:isNewTrade?executionEvidence:null};
 // Record explicit evidence for why an in-band observed trade did not enter.
 // This is diagnostic only, never an invented fill or weaker eligibility rule.
 if(isNewTrade&&Number.isFinite(fdvUsd)&&fdvUsd>=focusEntryMinUsd&&
   fdvUsd<=focusEntryMaxUsd&&!prior){
  const failures=sniperEntryFailures(x,earlyCapRules);
  t.earlyCapDiagnostic={at:now,fdvUsd,eligible:failures.length===0,
   failures,observedSide:tradeSide,buySol3s:x.metrics?.buySol3s??null,
   buyerWallets3s:x.metrics?.uniqueBuyers3s??null,
   coverageConfirmed:x.metrics?.coverageConfirmed===true};
  const signature=failures.join('|')||'EARLY_CAP_SIGNAL_ELIGIBLE';
  if(t.lastEarlyCapFailureSignature!==signature){
   t.lastEarlyCapFailureSignature=signature;
   record({type:'early_cap_entry_diagnostic',mint:t.mint,at:now,
    fdvUsd,failures,eligible:failures.length===0,
    observedSequence:x.seq,observedSide:tradeSide,
    note:'Observed early cap setup check only; no synthetic fills'});
  }
 }
  const {position,events,changed}=advanceEarlyCapLedger(earlyCapPositions,x,earlyCapRules);
 if(!position)return false;
 if(changed){
  t.earlyCapStatus=position.status;
  if(!events.length)queueEarlyCapSave();
 }
 if(events.length){
  for(const e of events)record(e);
  saveEarlyCapPositions();emit();
 }
 return changed||events.length>0;
}
function assess(t,now=Date.now(),isNewTrade=false,tradeSide=null,tradeCapSol=null,executionEvidence=null,tradeSol=null){
 // Record the confirmed research Runner transition BEFORE the Entries screen
 // can pin this same tick. Otherwise a simultaneous Entries promotion would
 // suppress POTENTIAL_RUNNER and systematically bias early-entry research.
 // No eligibility, trade, or First Alert rule is changed by this observation.
 if(firstRunnerRules.enabled&&isNewTrade&&!isPinned(t)&&!t.entryDismissed&&
  !firstRunnerPositions.has(t.mint))updateSignal(t,now);
 const previousFirstAlertAt=t.firstSignal?.at??null;
 const result=analyzeToken(t,now,solUsd,rules),oldStage=t.stage;
 if(legacyNewEntriesEnabled&&!t.entryDismissed&&result.qualified&&!isPinned(t)&&!feedHealth(now).newEntriesPaused){
  t.entryPinnedAt=now;
  t.firstSignal={
   at:now,setupType:result.setupType,capUsd:result.capUsd,capSol:t.capSol,
   firstRunnerAt:t.intelligence?.firstRunnerAt??null,
   baselineUsd:result.baselineUsd,
   buySol15s:result.flow['15s'].buySol,buyers15s:result.flow['15s'].buyers,
   buyShare15s:result.flow['15s'].buyShare,flowStrength:result.strength,
   firstConfirmedAt:t.firstConfirmedAt,
   launchObservationDelayMs:t.firstConfirmedAt===null?null:Math.max(0,t.firstConfirmedAt-t.launched),
   // Freeze the last known classified observation BEFORE any signal decision.
   // A stale, insufficient or unconfirmed sample is deliberately UNKNOWN.
   sentimentAtSignal:captureSentimentAtSignal(marketSentiment.status(),now)
  };
  pinnedEntries.set(t.mint,{mint:t.mint,pinnedAt:now,name:t.name,symbol:t.symbol,
   firstSignal:t.firstSignal});
  saveEntries();
  record({type:'entry_signal',mint:t.mint,at:now,signal:{...t.firstSignal},
   rules:{entryMinUsd:rules.entryMinUsd,entryMaxUsd:rules.entryMaxUsd,
    earlyMinUsd:rules.earlyMinUsd,breakoutMaxUsd:rules.breakoutMaxUsd,
    absorptionMaxUsd:rules.absorptionMaxUsd,minBuySol:rules.minBuySol,
    minUniqueBuyers:rules.minUniqueBuyers,minBuyShare:rules.minBuyShare},
   coverage:{firstConfirmedAt:t.firstConfirmedAt,launchAt:t.launched,
    gaps:t.coverageGaps,attempts:t.subscriptionAttempts}});
  result.stage='ENTRY_WATCH';
  result.reason='Qualified '+result.setupType?.replaceAll('_',' ').toLowerCase()+'; pinned until manually dismissed';
  result.originalSetupType=t.firstSignal.setupType;
 }
 if(isPinned(t)&&t.entryPinnedAt===null)t.entryPinnedAt=pinnedEntries.get(t.mint).pinnedAt;
 if(isPinned(t)&&!t.firstSignal)t.firstSignal=pinnedEntries.get(t.mint).firstSignal||null;
 t.stage=result.stage;t.decisionReason=result.reason;t.decision=result;
 if(oldStage!==t.stage)record({type:'stage_transition',mint:t.mint,at:now,
  from:oldStage,to:t.stage,reason:result.reason,
  capSol:t.capSol,solUsd});
 if(t.stage==='REJECTED'&&oldStage!=='REJECTED'){
  persistedRejections.set(t.mint,{mint:t.mint,reason:result.reason,at:now});
  saveRejections();
 }
 updateSignal(t,now);
 const paperChange=updatePaper(t,now,isNewTrade,tradeSide,tradeCapSol,executionEvidence);
 const newFirstAlert=!!t.firstSignal&&previousFirstAlertAt===null&&
  Number.isFinite(t.firstSignal.at);
 const firstAlertChange=updateFirstAlert(t,now,isNewTrade,tradeSide,tradeCapSol,
  newFirstAlert,executionEvidence);
 const studyChange=updateFirstAlertStudy(t,now,isNewTrade,tradeSide,tradeCapSol,
  newFirstAlert,executionEvidence);
 const selectiveChange=updateSelectiveFirstAlert(t,now,isNewTrade,tradeSide,tradeCapSol,newFirstAlert,executionEvidence);
 const v21Change=updateSelectiveV21(t,now,isNewTrade,tradeSide,tradeCapSol,newFirstAlert,executionEvidence,tradeSol);
 const runnerHoldChange=updateRunnerHold(t,now,isNewTrade,tradeSide,tradeCapSol,executionEvidence,tradeSol);
 const firstRunnerChange=updateFirstRunner(t,now,isNewTrade,tradeSide,tradeCapSol,executionEvidence);
 const earlyCapChange=updateEarlyCap(t,now,isNewTrade,tradeSide,tradeCapSol,executionEvidence);
  const entryRetired=autoRetireCompletedEntry(t.mint,now);
 return oldStage!==t.stage||paperChange||firstAlertChange||studyChange||selectiveChange||v21Change||runnerHoldChange||firstRunnerChange||earlyCapChange||entryRetired;
}
function coverageGap(t,at,reason){
 if(!t)return;
 t.coverageGaps++;t.lastCoverageInterruptedAt=at;t.lastCoverageReason=reason;
 if(organic.interrupt(t.mint,at,reason))queueOrganicSave();
 marketObservations.coverage({mint:t.mint,at,kind:'GAP',reason});
 if(dipStructure.rules.enabled){
  journalDipStructureEvents(dipStructure.interrupt(t.mint,at,reason));
  queueDipStructureSave();
 }
 if(dipEntryResearch.rules.enabled){
  journalDipEntryResearchEvents(
   dipEntryResearch.invalidateMint(t.mint,at,'DR1_COVERAGE_GAP_'+reason));
  queueDipEntryResearchSave();
 }
 if(dipPaper.rules.enabled){
  journalDipPaperEvents(dipPaper.interrupt(t.mint,at,
   'DR1_COVERAGE_GAP_'+reason));
  queueDipPaperSave();
 }
 if(dipDiscovery.rules.enabled){
  dipDiscovery.coverage({mint:t.mint,at,kind:'GAP',reason});queueDipDiscoverySave();
 }
 t.lastObservedFdvUsd=null; // no crossing from one side of a gap to the other
 interruptMonitoring(t.mint,reason,at);
 record({type:'coverage_gap',mint:t.mint,at,reason,
  lastTradeAt:t.totals.lastObservedAt,
  subscribedSince:t.lastConfirmedAt,coverageComplete:false});
}
function markConfirmed(t,mint,now,via){
 if(confirmed.has(mint))return;
 confirmed.add(mint);
 marketObservations.coverage({mint,at:now,kind:'CONFIRMED'});
 if(dipDiscovery.rules.enabled){
  dipDiscovery.coverage({mint,at:now,kind:'CONFIRMED'});queueDipDiscoverySave();
 }
 if(!Number.isFinite(feedFirstConfirmedAt))feedFirstConfirmedAt=now;
 if(t){
  resumeMonitoring(mint,now);
  if(t.firstConfirmedAt===null)t.firstConfirmedAt=now;
  t.lastConfirmedAt=now;t.retryAfter=0;
 }
 record({type:'subscription_confirmed',mint,at:now,via,
  requestedAt:requestedAt.get(mint)||null,
  delayMs:requestedAt.has(mint)?Math.max(0,now-requestedAt.get(mint)):null,
  launchAt:t?.launched||null,
  launchToConfirmedMs:t?.launched?Math.max(0,now-t.launched):null});
}
function writeOutcomeCheckpoints(now=Date.now()){
 for(const t of items.values()){
  const signalAt=t.firstSignal?.at;
  if(!Number.isFinite(signalAt))continue;
  if(!Array.isArray(t.checkpointDone))t.checkpointDone=[];
  for(const horizonMs of [60000,300000,600000]){
   if(now<signalAt+horizonMs||t.checkpointDone.includes(horizonMs))continue;
   t.checkpointDone.push(horizonMs);
   const latest=t.totals.lastObservedAt;
   const recent=Number.isFinite(latest)&&now-latest<=10000&&t.tracking;
   record({type:'outcome_checkpoint',mint:t.mint,at:now,
    signalAt,targetAt:signalAt+horizonMs,horizonMs,lateByMs:Math.max(0,now-signalAt-horizonMs),
    live:!!t.tracking,lastTradeAt:latest,
    observedNearCheckpoint:!!recent,
    capSol:recent?t.capSol:null,
    solUsd:recent?solUsd:null,quoteAt:recent?solUsdTime:null,
    note:recent?'Recent observed FDV; not a guaranteed executable price':
     'No recent valuation available; do not infer future return'});
  }
 }
}
function desiredPlan(now=Date.now()){
 // Derive DR.1 monitoring eligibility from actual verified price evidence.
 // This does not create an entry signal or change First Alert criteria.
 for(const t of items.values()){
  const entry=dipDiscovery.records.get(t.mint);
  t.dipResearchEligible=dipDiscovery.candidate(t.mint,now);
  t.dipResearchLastCoveredAt=entry?.lastCoveredAt??null;
 }
 // A healthy *global* feed is required before diagnosing per-token silence.
 // Preserve exposure monitoring even when there is little/no token volume.
 const streamHealthy=feedHealth(now).status==='HEALTHY';
 const eligible=[...items.values()]
  .filter(t=>!t.retryAfter||t.retryAfter<=now)
  .filter(t=>{
   const risk=rugRisk.records.has(t.mint)?
    rugRisk.assess(t.mint,{now,discovery:dipDiscovery.records.get(t.mint)}):null;
   return subscriptionHygiene.evaluate(t,{now,feedHealthy:streamHealthy,
    risk,protectedOpen:hasLegacyOpenExposure(t)}).eligible;
  })
  .map(t=>{
   if(legacyNewEntriesEnabled)return t;
   // The live pipeline should not reserve provider capacity for old
   // WATCHING/PENDING_ENTRY experiments that are no longer allowed to fill.
   // Preserve genuinely OPEN positions for observed exits, and never mutate
   // the underlying token or historical paper ledger in this scheduler view.
   const onlyOpen=x=>x==='OPEN'?'OPEN':null;
   const activeLegacy=[
    t.paperStatus,t.shadowStatus,t.firstAlertStatus,
    t.selectiveFirstAlertStatus,t.selectiveV21Status,
    t.runnerHoldStatus,t.firstRunnerStatus,t.earlyCapStatus
   ].some(x=>x==='OPEN');
   return {...t,
    entryPinnedAt:activeLegacy?t.entryPinnedAt:null,
    paperStatus:onlyOpen(t.paperStatus),
    shadowStatus:onlyOpen(t.shadowStatus),
    firstAlertStatus:onlyOpen(t.firstAlertStatus),
    selectiveFirstAlertStatus:onlyOpen(t.selectiveFirstAlertStatus),
    selectiveV21Status:onlyOpen(t.selectiveV21Status),
    runnerHoldStatus:onlyOpen(t.runnerHoldStatus),
    firstRunnerStatus:onlyOpen(t.firstRunnerStatus),
    earlyCapStatus:onlyOpen(t.earlyCapStatus)
   };
  });
 return chooseSubscriptionPlan(eligible,maxSubscriptions,solUsd,rules,now,discoveryReserve);
}
function sync(){
 if(!connected||demo||!authed)return;
 const now=Date.now();
 for(const mint of [...active]){
  if(confirmed.has(mint))continue;
  const started=requestedAt.get(mint);
  if(started&&now-started>10000){
   active.delete(mint);requestedAt.delete(mint);
   const t=items.get(mint);
   if(t){
    t.confirmationTimeouts++;
    if(isPinned(t)){
     t.retryAfter=now+Math.min(60000,10000*Math.pow(2,Math.min(3,t.confirmationTimeouts)));
     t.decisionReason='Pinned entry awaiting provider retry after unconfirmed subscription';
    }else{
     const from=t.stage;
     t.stage='EXPIRED';
     t.decisionReason='Initial subscription not confirmed within ten seconds; no verified trade coverage';
     if(from!=='EXPIRED')record({type:'stage_transition',mint,at:now,from,
      to:'EXPIRED',reason:t.decisionReason});
    }
   }
   marketObservations.coverage({mint,at:now,kind:'TIMEOUT',
    reason:'subscription_timeout'});
   if(dipDiscovery.rules.enabled){
    dipDiscovery.coverage({mint,at:now,kind:'TIMEOUT'});queueDipDiscoverySave();
   }
   record({type:'subscription_timeout',mint,at:now,
    requestedAt:started,waitMs:now-started,
    pinned:!!t&&isPinned(t),error:'No provider acknowledgement'});
   notice='Subscription not confirmed; check PumpDev capacity or authentication.';
  }
 }
 for(const t of items.values())assess(t,now);
 const health=observeFeedState(now);
 const plan=desiredPlan(now);
 let selection=plan.mints;
 if(health.status==='QUOTA_LIMITED'){
  // Do NOT wipe active OPEN paper positions on an estimated or confirmed quota stop.
  // Pause discovery and only retain/request active or pending strategy positions.
  selection=protectQuotaSubscriptions([...items.values()],active,maxSubscriptions,{focused:focusEnabled});
 }else if(health.status==='STALE'){
  // Keep monitored positions subscribed, but periodically test one fresh launch
  // for resumed trade delivery. A complete freeze can otherwise deadlock forever
  // if the only retained subscriptions belong to inactive older tokens.
  const probe=chooseStaleRecoveryProbe([...items.values()],active,plan.mints,{
   now,lastProbeAt:lastFeedProbeAt,intervalMs:feedProbeIntervalMs,slots:maxSubscriptions,focused:focusEnabled
  });
  selection=probe.mints;
  if(probe.probeMint){
   lastFeedProbeAt=now;
   record({type:'feed_recovery_probe',at:now,mint:probe.probeMint,
    previousTradeAt:health.lastTradeAt,intervalMs:feedProbeIntervalMs,
    note:'One rate-limited fresh-launch subscription to detect recovery of the trade feed'});
  }
  const important=protectQuotaSubscriptions([...items.values()],active,maxSubscriptions,{focused:focusEnabled});
  for(const mint of important)if(!selection.includes(mint)&&selection.length<maxSubscriptions)
   selection.push(mint);
 }
 // Quota/stale recovery selectors must not bypass the risk/quiet-token
 // exclusion policy; genuinely OPEN exposure keeps its coverage.
 selection=selection.filter(mint=>{
  const entry=subscriptionHygiene.excluded.get(mint);
  return !entry||entry.until<=now||hasLegacyOpenExposure(items.get(mint));
 });
 const want=new Set(selection);
 const remove=[...active].filter(m=>!want.has(m));
 const add=[...want].filter(m=>!active.has(m));
 if(remove.length)send('unsubscribeTokenTrade',remove);
 if(add.length)send('subscribeTokenTrade',add);
 for(const mint of remove){
  const t=items.get(mint);
  if(t&&!t.tracking)marketObservations.coverage({mint,at:now,kind:'CLOSED',
   reason:'subscription_rotation'});
  if(dipDiscovery.rules.enabled){
   dipDiscovery.coverage({mint,at:now,kind:'CLOSED',reason:'subscription_rotation'});
   queueDipDiscoverySave();
  }
  const excluded=subscriptionHygiene.excluded.get(mint);
  if(excluded&&excluded.until>now)subscriptionHygiene.recordRelease(mint);
  record({type:'subscription_closed',mint,at:now,
   reason:excluded&&excluded.until>now?
    'hygiene_'+excluded.reason:t?.entryDismissed?'manually_dismissed':
    isPinned(t||{mint})?'capacity_rotation_for_fresh_launch':'rotation_or_expiration',
   evidence:excluded?.evidence??null,
   wasConfirmed:confirmed.has(mint)});
  if(t?.tracking&&!t.entryDismissed)coverageGap(t,now,'subscription_unsubscribed');
  active.delete(mint);confirmed.delete(mint);requestedAt.delete(mint);
 }
 for(const mint of add){
  active.add(mint);requestedAt.set(mint,now);
  marketObservations.coverage({mint,at:now,kind:'REQUESTED'});
  if(dipDiscovery.rules.enabled){
   dipDiscovery.coverage({mint,at:now,kind:'REQUESTED'});queueDipDiscoverySave();
  }
  const t=items.get(mint);if(t)t.subscriptionAttempts++;
  record({type:'subscription_requested',mint,at:now,
   attempt:t?.subscriptionAttempts??null,stage:t?.stage??null,
   pinned:!!t&&isPinned(t),launchAt:t?.launched??null,
   discoveryReserveConfigured:discoveryReserve});
 }
 for(const t of items.values()){
  const was=t.tracking;
  t.tracking=confirmed.has(t.mint);
  if(t.tracking&&!was){
   resumeMonitoring(t.mint,now);
   if(t.startedTrackingAt===null)t.startedTrackingAt=now;
   if(t.firstConfirmedAt===null)t.firstConfirmedAt=now;
   t.lastConfirmedAt=now;
   if(t.stage==='QUEUED'){
    t.stage='SAMPLING';
    record({type:'stage_transition',mint:t.mint,at:now,
     from:'QUEUED',to:'SAMPLING',reason:'Live provider subscription confirmed'});
   }
   t.decisionReason=isPinned(t)?
    'Long-term entry subscription confirmed; pinned until dismissal':
    'Subscribed: measuring early buys, sells and wallet participation';
  }
  if(!t.tracking&&was&&!['REJECTED','EXPIRED'].includes(t.stage))
   t.decisionReason=isPinned(t)?
    'Pinned entry has interrupted live coverage; awaiting capacity or reconnection':
    'Trade stream interrupted; awaiting fresh monitoring slot';
  updateSignal(t,now);
 }
 if(remove.length||add.length)emit();
}
function handleMessage(raw){
 let e;try{e=JSON.parse(typeof raw.data==='string'?raw.data:String(raw.data))}catch{return}
 if(e.type==='subscribed'&&e.method==='subscribeTokenTrade'){
  const now=Date.now();
  for(const mint of e.keys||[]){
   if(active.has(mint))markConfirmed(items.get(mint),mint,now,'provider_ack');
  }
  sync();emit();return;
 }
 if(e.type==='unsubscribed'&&e.method==='unsubscribeTokenTrade'){
  for(const mint of e.keys||[]){
   subscriptionHygiene.confirmRelease(mint);
   confirmed.delete(mint);
  }
  emit();return;
 }
 if(e.type==='auth'){
  authed=e.status==='ok';
  if(!authed){
   notice='Trade authentication not active ('+safe(e.status||'error',30)+'); launch monitoring still works.';
   for(const t of items.values()){
    if(t.tracking)coverageGap(t,Date.now(),'provider_auth_lost');
    t.tracking=false;
    updateSignal(t,Date.now());
    updatePaper(t,Date.now(),false);
   }
   active.clear();confirmed.clear();requestedAt.clear();
  }
  else notice='';
  send('subscribeNewToken');sync();emit();return;
 }
 if(e.type==='error'||e.type==='notice'){
  if(explicitProviderQuotaNotice(e)){
   providerQuotaNotice=true;
   record({type:'provider_quota_notice',at:Date.now(),reason:safe(e.message||e.code,220),
    source:'explicit_provider_message'});
  }
  notice=safe(e.message||e.code,220);
  sync();observeFeedState();emit();return
 }
 if(e.type)return;
 if(e.txType==='create'){create(e);sync();return}
 if(e.txType==='buy'||e.txType==='sell'){
  // Quota is message-based, not unique-trade-based.
  countTradeMessage();
  const t=items.get(e.mint);
  if(t){
   if(active.has(e.mint)&&!confirmed.has(e.mint)){
    const confirmedAt=Date.now();
    markConfirmed(t,e.mint,confirmedAt,'first_trade');
    t.tracking=true;
    if(t.startedTrackingAt===null)t.startedTrackingAt=confirmedAt;
   }
   const now=Date.now(),trade=normalizeTrade(e,now);
   if(trade&&!tradeDedup.isDuplicate(t.mint,trade,e,now)){
    const executionEvidence=captureExecutionEvidence(e,trade,solUsd,now);
    const executionQuality=observeExecutionEvidence(executionEvidence,t.mint,now);
    // The journal must never label an absent provider quote flag as true.
    // Record BOTH raw declared status and independent source corroboration.
    record({...tradeRecord(e,trade,t.mint,now,solUsd),
     solUsdAt:solUsdTime,solUsdSource,
     reserveModelEligible:executionQuality.available,
     executionEvidenceFailures:executionQuality.failedChecks.slice(0,9),
     executionEvidenceContextDetail:executionQuality.contextFailureDetail,
     executableRouteVerified:false});
    appendTrade(t.trades,trade,now);
    recordLedger(t.totals,trade);
    const healthyTrade=feedHealth(now).status==='HEALTHY';
    recordMarketEvents(marketObservations.trade({
     mint:t.mint,at:now,side:trade.side,sol:trade.sol,
     capSol:trade.capSol,solUsd,solUsdAt:solUsdTime,
     wallet:trade.wallet,confirmed:confirmed.has(t.mint)&&t.tracking,
     feedHealthy:healthyTrade
    }));
    let highCap=null;
    if(dipDiscovery.rules.enabled){
     highCap=dipDiscovery.trade({
      mint:t.mint,at:now,capSol:trade.capSol,solUsd,
      solUsdAt:solUsdTime,confirmed:confirmed.has(t.mint)&&t.tracking,
      feedHealthy:healthyTrade,sequence:(t.paperSeq??0)+1,
      side:trade.side,sol:trade.sol,name:t.name,symbol:t.symbol,
      creator:t.creator
     });
     for(const event of highCap.events)record(event);
     if(highCap.accepted)queueDipDiscoverySave();
     if(highCap.events.length){saveDipDiscovery();emit();}
    }
    if(trade.capSol!==null){
     t.capSol=trade.capSol;t.capObserved=now;
     t.peakCapSol=t.peakCapSol===null?trade.capSol:Math.max(t.peakCapSol,trade.capSol);
    }
    if(Number.isFinite(trade.capSol)&&Number.isFinite(solUsd)&&solUsd>0)
     updateObservedCrossing(t,now,trade.capSol*solUsd);
    t.paperSeq=(t.paperSeq??0)+1;
    // DR.2 observes the same already-deduplicated received trade; it never
    // alters the First Alert / Selective signal or cash/account paths.
    if(rugRisk.rules.enabled&&
     Number.isFinite(dipDiscovery.records.get(t.mint)?.firstAbove15kAt)){
     const accepted=rugRisk.observeTrade({
      mint:t.mint,at:now,side:trade.side,wallet:trade.wallet,
      sol:trade.sol,creator:t.creator,
      confirmed:confirmed.has(t.mint)&&t.tracking,
      feedHealthy:healthyTrade,
      // DR.2 does not convert stale SOL/USD to a fresh liquidity estimate.
      executionEvidence:Number.isFinite(solUsdTime)&&solUsdTime<=now&&
       now-solUsdTime<=90000?executionEvidence:null
     });
     if(accepted)queueRugRiskSave();
    }
    // A source trade rejected due to missing/stale price, subscription,
    // or health evidence invalidates DR3 continuity immediately. DR1
    // can reset a segment internally without incrementing its segment ID,
    // so a later fresh quote MUST NOT bridge the rejected observation.
    if(dipStructure.rules.enabled&&highCap&&!highCap.accepted&&
     highCap.reason!=='OUT_OF_ORDER_OR_DUPLICATE'){
     const failedReason='DR1_UNVERIFIED_OBSERVATION_'+(highCap.reason||'UNKNOWN');
     journalDipStructureEvents(dipStructure.interrupt(t.mint,now,failedReason));
     queueDipStructureSave();
     if(dipEntryResearch.rules.enabled){
      journalDipEntryResearchEvents(
       dipEntryResearch.invalidateMint(t.mint,now,failedReason));
      queueDipEntryResearchSave();
     }
     if(dipPaper.rules.enabled){
      journalDipPaperEvents(dipPaper.interrupt(t.mint,now,failedReason));
      queueDipPaperSave();
     }
    }
    // OVE watches only independently accepted and ordered DR.1 price receipts.
    // Risk verification must be fresh; never turn an unknown risk into approval.
    if(organic.rules.enabled&&highCap?.accepted){
     const source=dipDiscovery.records.get(t.mint);
     const riskAtReceipt=rugRisk.assess(t.mint,{now,discovery:source});
     const observation=organic.observe({
      mint:t.mint,at:now,fdvUsd:highCap.fdvUsd,
      sourceSegment:source?.segment,sequence:t.paperSeq,
      side:trade.side,sol:trade.sol,wallet:trade.wallet,
      risk:riskAtReceipt,feedHealthy:healthyTrade,
      coverageConfirmed:source?.coverageStatus==='CONFIRMED'
     });
     for(const evt of observation.events)record(evt);
     if(observation.changed||observation.events.length)queueOrganicSave();
    }else if(organic.rules.enabled&&highCap&&!highCap.accepted&&
     highCap.reason!=='OUT_OF_ORDER_OR_DUPLICATE'){
     if(organic.interrupt(t.mint,now,'UNVERIFIED_PRICE_RECEIPT'))
      queueOrganicSave();
    }
    // DR.3 only consumes accepted DR.1 price receipts. No historical
    // backfill, inferred candles, entries, or interaction with existing
    // account ledgers. Risk context is frozen at the exact transition.
    if(dipStructure.rules.enabled&&highCap?.accepted){
     const source=dipDiscovery.records.get(t.mint);
     const riskAtReceipt=rugRisk.assess(t.mint,{now,discovery:source});
     const result=dipStructure.observe({
      mint:t.mint,at:now,fdvUsd:highCap.fdvUsd,
      sourceSegment:source?.segment,sequence:t.paperSeq,
      sourceAccepted:highCap.accepted,
      coverageStatus:source?.coverageStatus,
      feedHealthy:healthyTrade,
      side:trade.side,sol:trade.sol,wallet:trade.wallet,
      name:t.name,symbol:t.symbol,creator:t.creator,
      risk:riskAtReceipt
     });
     if(result.accepted)queueDipStructureSave();
     journalDipStructureEvents(result.events);
     if(dipEntryResearch.rules.enabled){
      // DR.3's bounded record cache can evict ANOTHER mint on this
      // receipt. Revoke that mint's pending DR.4 confirmation rather
      // than leaving an orphaned model with unknown price coverage.
      for(const receipt of result.events)if(
       receipt.mint!==t.mint&&
       (receipt.type==='dip_price_segment_interrupted'||
        receipt.type==='dip_episode_closed')){
       journalDipEntryResearchEvents(
        dipEntryResearch.invalidateMint(receipt.mint,now,
         'DR3_OTHER_MINT_RESEARCH_EVICTED'));
       if(dipPaper.rules.enabled)
        journalDipPaperEvents(dipPaper.interrupt(receipt.mint,now,
         'DR3_OTHER_MINT_RESEARCH_EVICTED'));
      }
      if(result.accepted){
       const confirmation=dipEntryResearch.observe({
        mint:t.mint,at:now,fdvUsd:highCap.fdvUsd,
        sourceSegment:source?.segment,sequence:t.paperSeq,
        sourceAccepted:result.accepted,feedHealthy:healthyTrade,
        side:trade.side,wallet:trade.wallet,
        structureRecord:dipStructure.records.get(t.mint),
        structureEvents:result.events,
        risk:riskAtReceipt
       });
       if(confirmation.accepted)queueDipEntryResearchSave();
       journalDipEntryResearchEvents(confirmation.events);
       if(dipPaper.rules.enabled){
        // Settle EXISTING positions on the current received trade BEFORE
        // queuing DR4 confirmations from that very same trade. No
        // same-tick execution and NO synthetic reserve evidence.
        const reserveFresh=Number.isFinite(solUsdTime)&&
         solUsdTime<=now&&now-solUsdTime<=90000;
        journalDipPaperEvents(dipPaper.observe({
         mint:t.mint,at:now,fdvUsd:highCap.fdvUsd,
         sourceSegment:source?.segment,sequence:t.paperSeq,
         sourceAccepted:confirmation.accepted,
         feedHealthy:healthyTrade,
         executionEvidence:reserveFresh?executionEvidence:null,
         risk:riskAtReceipt
        }));
        journalDipPaperEvents(
         dipPaper.receiveModelEvents(confirmation.events));
        queueDipPaperSave();
       }
      }else{
       journalDipEntryResearchEvents(
        dipEntryResearch.invalidateMint(t.mint,now,
         'DR3_REJECTED_CAUSAL_PRICE_RECEIPT'));
       queueDipEntryResearchSave();
       if(dipPaper.rules.enabled){
        journalDipPaperEvents(dipPaper.interrupt(t.mint,now,
         'DR3_REJECTED_CAUSAL_PRICE_RECEIPT'));
        queueDipPaperSave();
       }
      }
     }
    }
    const changed=assess(t,now,true,trade.side,trade.capSol,executionEvidence,trade.sol);
    if(t.stage==='REJECTED'||t.stage==='EXPIRED'||changed)sync();
   }
   emit();
  }
  if(enforceLocalQuota&&available()<=0)sync();
 }
}
function connect(){
 connected=false;authed=false;
 ws=new WebSocket('wss://pumpdev.io/ws');
 ws.addEventListener('open',()=>{
  connected=true;retry=1000;notice='';
  if(apiKey)ws.send(JSON.stringify({method:'auth',key:apiKey}));
  else{send('subscribeNewToken');notice='Keyless mode: live launches available; 50k free-key quota requires authentication.'}
  emit();
 });
 ws.addEventListener('message',handleMessage);
 ws.addEventListener('error',()=>{notice='PumpDev WebSocket transport issue';emit()});
 ws.addEventListener('close',()=>{
  connected=false;authed=false;feedFirstConfirmedAt=null;
  launchesSinceLastTrade=0;
  for(const t of items.values()){
   if(t.tracking)coverageGap(t,Date.now(),'websocket_disconnected');
   t.tracking=false;
   updateSignal(t,Date.now());
   updatePaper(t,Date.now(),false);
  }
  active.clear();confirmed.clear();requestedAt.clear();
  if(!shuttingDown)setTimeout(connect,retry).unref?.();retry=Math.min(30000,retry*2);emit();
 });
}
async function refreshSolPrice(){
 if(process.env.SOL_USD_PRICE)return;
 try{
  const r=await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot',{
   headers:{accept:'application/json'},signal:AbortSignal.timeout(5000),redirect:'error'});
  if(!r.ok)throw Error('spot unavailable');
  const body=await r.json(),price=Number(body?.data?.amount);
  if(!Number.isFinite(price)||price<=0)throw Error('bad price');
  solUsd=price;solUsdTime=Date.now();solUsdSource='Coinbase SOL-USD spot';
 }catch{if(solUsdTime&&Date.now()-solUsdTime>300000){solUsd=null;solUsdSource='unavailable'}}
 emit();
}
// Recover journal tail after checkpoint (no account, position or signal replay).
await recoverMarketObservationTail();
await recoverDipDiscoveryTail();
marketObservations.markRestart(Date.now());
dipDiscovery.markRestart(Date.now());
rugRisk.markRestart(Date.now());
dipStructure.markRestart(Date.now());
journalDipEntryResearchEvents(dipEntryResearch.markRestart(Date.now()));
const dipPaperRestartReceipts=dipPaper.markRestart(Date.now());
// A first registration starts AFTER any pre-existing DR5 paper history.
// Existing registrations retain their last event cursor, including
// unresolved restart outcomes for positions they actually enrolled.
if(dipPaperWarning){
 dipForward.quarantinedReason='DR5_PAPER_LEDGER_CHECKPOINT_UNAVAILABLE';
 dipForward.rules.enabled=false;
}
if(dipForward.registeredAt!==null&&
 dipForward.lastConsumedEventId>dipPaper.lastEventId){
 dipForward.quarantinedReason='DR5_CHECKPOINT_BEHIND_FORWARD_CURSOR';
 dipForward.rules.enabled=false;
}
if(dipForward.rules.enabled){
 dipForward.register({config:dipForwardRegistration,now:Date.now(),
  paperEventCursor:dipPaper.lastEventId});
 dipForward.markRestart();
 const unconsumed=dipPaper.events.filter(e=>
  e.id>dipForward.lastConsumedEventId);
 if(unconsumed.length)dipForward.consume(unconsumed);
}
journalDipPaperEvents(dipPaperRestartReceipts);
if(dipForward.rules.enabled)saveDipForward();
if(dipPaper.rules.enabled)saveDipPaper();
if(dipDiscovery.rules.enabled)saveDipDiscovery();
if(rugRisk.rules.enabled)saveRugRisk();
if(dipStructure.rules.enabled)saveDipStructure();
if(dipEntryResearch.rules.enabled)saveDipEntryResearch();
marketSentiment.startSession(Date.now());
// Create the initial durable checkpoint BEFORE receiving live data, so a
// crash in the first five seconds still has a cursor for journal-tail replay.
saveMarketObservations();
restoreSnapshot();
// Reconcile ALL three independently persisted strategy ledgers. An interrupted
// pending entry is cancelled; an OPEN paper position remains OPEN but is marked
// as having incomplete observation coverage (never an invented sale).
if(!demo){
 const at=Date.now();
 for(const {positions,tag,save,key} of ledgers()){
  let changes=0;
  for(const [mint,previous] of positions){
   let next=previous,changed=false;
   const pending=reconcilePendingRestart(next,{at,strategy:tag,
    reason:tag==='first_alert_trade'?
     'COLLECTOR_RESTART_INTERRUPTED_FIRST_ALERT_ENTRY':
     tag==='shadow_trade'?'COLLECTOR_RESTART_INTERRUPTED_SHADOW_CONFIRMATION':
     'COLLECTOR_RESTART_INTERRUPTED_CONFIRMATION'});
   if(pending.changed){
    next=pending.position;changed=true;record(pending.event);
   }
   // A dismissed watchlist is authoritative. Never recover an OPEN ledger
   // silently under a previously dismissed mint.
   if(dismissedEntries.has(mint)){
    const dismissed=transitionPositionOnDismiss(next,{at,strategy:tag});
    if(dismissed.changed){next=dismissed.position;changed=true;record(dismissed.event)}
   }else if(next.status==='OPEN'){
    const interrupted=interruptPositionCoverage(next,{at,reason:'collector_restart'});
    if(interrupted.changed){next=interrupted.position;changed=true}
   }
   if(!changed)continue;
   positions.set(mint,next);changes++;
   const token=items.get(mint);if(token&&key)token[key]=next.status;
  }
  if(changes)save();
 }
 // Clear already-finished pins from previous sessions without altering ledgers.
  for(const mint of [...pinnedEntries.keys()])autoRetireCompletedEntry(mint,at);
  // Replay only the saved pin/entry record. No historical trades, entry quotes
 // or order fills are manufactured from a snapshot or signal timestamp.
 let restored=0;
 for(const [mint,pin] of pinnedEntries){
  if(items.has(mint)||dismissedEntries.has(mint)||!isValidMint(mint))continue;
  const t=normalizeMetadataToken({mint,name:pin.name,symbol:pin.symbol});
  t.launched=pin.pinnedAt;
  t.entryPinnedAt=pin.pinnedAt;
  t.firstSignal=pin.firstSignal||null;
  t.entryDismissed=false;t.stage='ENTRY_WATCH';
  t.decisionReason='Pinned entry restored; awaiting verified live subscription';
  items.set(mint,t);enqueueMetadata(t);restored++;
 }
 for(const [mint,p] of new Map([
  ...(!focusEnabled?[...paperPositions].filter(([,p])=>p.status==='OPEN'):[]),
  ...(!focusEnabled?[...shadowPositions].filter(([,p])=>p.status==='OPEN'):[]),
  ...[...firstAlertPositions].filter(([,p])=>p.status==='OPEN'),
  ...[...selectivePositions].filter(([,p])=>p.status==='OPEN'),
   ...[...v21Positions].filter(([,p])=>p.status==='OPEN'),
  ...[...runnerHoldPositions].filter(([,p])=>p.status==='OPEN'),
  ...(!focusEnabled?[...firstRunnerPositions].filter(([,p])=>p.status==='OPEN'):[]),
  ...[...earlyCapPositions].filter(([,p])=>p.status==='OPEN')
 ])){
  if(dismissedEntries.has(mint)||!isValidMint(mint))continue;
  let t=items.get(mint);
  if(!t){
   const paper=paperPositions.get(mint),alert=firstAlertPositions.get(mint),selective=selectivePositions.get(mint),v21=v21Positions.get(mint),hold=runnerHoldPositions.get(mint),early=firstRunnerPositions.get(mint),sniper=earlyCapPositions.get(mint);
   const anchor=paper?.openedAt??alert?.alertAt??selective?.alertAt??v21?.alertAt??hold?.openedAt??early?.openedAt??sniper?.openedAt??p.openedAt??Date.now();
   const original=pinnedEntries.get(mint);
   t=normalizeMetadataToken({mint,name:original?.name||'Recovered paper position',
    symbol:original?.symbol||'PAPER',marketCapSol:null});
   t.launched=paper?.signalAt??alert?.alertAt??hold?.alertAt??early?.alertAt??sniper?.signalAt??anchor;
   const earlyOnly=!original&&!paper&&!alert&&!hold&&(!!early||!!sniper);
   if(earlyOnly){
    // This strategy intentionally precedes Entries; a recovery cannot
    // retroactively claim that a qualifying watchlist alert ever happened.
    t.entryPinnedAt=null;t.firstSignal=null;t.stage='MONITORING';
   }else{
    t.entryPinnedAt=original?.pinnedAt??anchor;
    t.firstSignal=original?.firstSignal||{
     at:t.entryPinnedAt,setupType:'RECOVERED_OPEN_POSITION',
     capUsd:paper?.entryFdvUsd??alert?.alertFdvUsd??hold?.entryFdvUsd??null};
    t.stage='ENTRY_WATCH';
    pinnedEntries.set(mint,{mint,pinnedAt:t.entryPinnedAt,name:t.name,
     symbol:t.symbol,firstSignal:t.firstSignal});
   }
   items.set(mint,t);enqueueMetadata(t);restored++;
  }
  // Snapshot could exist without a persisted pin or with stale token statuses.
  t.paperStatus=paperPositions.get(mint)?.status??null;
  t.shadowStatus=shadowPositions.get(mint)?.status??null;
  t.firstAlertStatus=firstAlertPositions.get(mint)?.status??null;
   t.selectiveFirstAlertStatus=selectivePositions.get(mint)?.status??null;
   t.selectiveV21Status=v21Positions.get(mint)?.status??null;
  t.runnerHoldStatus=runnerHoldPositions.get(mint)?.status??null;
  t.firstRunnerStatus=firstRunnerPositions.get(mint)?.status??null;
  t.earlyCapStatus=earlyCapPositions.get(mint)?.status??null;
  t.paperSeq=Math.max(t.paperSeq||0,positionSequenceFloor(
   paperPositions.get(mint),shadowPositions.get(mint),firstAlertPositions.get(mint),selectivePositions.get(mint),v21Positions.get(mint),runnerHoldPositions.get(mint),firstRunnerPositions.get(mint),earlyCapPositions.get(mint)));
  const firstRunnerOnly=(firstRunnerPositions.get(mint)?.status==='OPEN'||earlyCapPositions.get(mint)?.status==='OPEN')&&
   !pinnedEntries.has(mint)&&!['OPEN','PENDING_ENTRY'].includes(paperPositions.get(mint)?.status)&&
   !['OPEN','PENDING_ENTRY'].includes(firstAlertPositions.get(mint)?.status)&&
   !['OPEN','PENDING_ENTRY'].includes(selectivePositions.get(mint)?.status)&&
   !['WATCHING','PENDING_ENTRY','OPEN'].includes(v21Positions.get(mint)?.status)&&
   runnerHoldPositions.get(mint)?.status!=='OPEN';
  if(!isPinned(t)&&!firstRunnerOnly){
   t.entryPinnedAt=t.entryPinnedAt??p.openedAt??p.alertAt??Date.now();
   t.firstSignal=t.firstSignal??{at:t.entryPinnedAt,
    setupType:'RECOVERED_OPEN_POSITION'};
   t.stage='ENTRY_WATCH';
   pinnedEntries.set(mint,{mint,pinnedAt:t.entryPinnedAt,name:t.name,
    symbol:t.symbol,firstSignal:t.firstSignal});
   restored++;
  }
  t.decisionReason=firstRunnerOnly?
   'OPEN early-entry paper position restored without inventing an Entries alert; awaiting live trade coverage':
   'OPEN simulated position restored; coverage interrupted until new trade confirmation';
 }
 if(restored){saveEntries();saveSnapshot()}
}
if(!demo){connect();void refreshSolPrice();setInterval(refreshSolPrice,60000).unref?.();setInterval(saveSnapshot,2000).unref?.();
 setInterval(saveMarketObservations,5000).unref?.();
 setInterval(saveMarketSentiment,5000).unref?.()}
else{
 solUsd=150;solUsdTime=Date.now();solUsdSource='synthetic demo';
 const names=[['Nothing Ever Happens','NEVER'],['Cat In A Suit','CAT'],['Moon Frog','FROG'],['Neon Trader','NEON']];
 let i=0;
 function next(){
  const [name,symbol]=names[i%names.length];
  const mint=('Demo'+String(i+1).replace(/0/g,'A')+'A'.repeat(43)).slice(0,44);
  create({mint,name,symbol,marketCapSol:25+Math.random()*14});
  const t=items.get(mint);t.description='Synthetic demo token, not on-chain';i++;
 }
 next();next();next();setInterval(next,14000).unref?.();
 setInterval(()=>{
  const newest=[...items.values()].slice(-5);
  for(const t of newest){
   const now=Date.now(),side=Math.random()>.43?'buy':'sell';
   const x={at:now,side,wallet:'DemoWallet'+Math.floor(Math.random()*30),sol:Math.random()*.4,
    capSol:Math.max(3,(t.capSol||28)+(Math.random()-.47)*1.2)};
   record({type:'trade',at:now,mint:t.mint,side, wallet:x.wallet,
    sol:x.sol,tokenAmount:null,capSol:x.capSol,solUsd,
    signature:null,slot:null,txIndex:null,ixIndex:null,source:'SYNTHETIC_DEMO'});
   appendTrade(t.trades,x,now);recordLedger(t.totals,x);
   // Demo is explicitly synthetic and has no provider-confirmed coverage.
   marketObservations.coverage({mint:t.mint,at:now,kind:'CONFIRMED'});
   recordMarketEvents(marketObservations.trade({mint:t.mint,at:now,
    side:x.side,sol:x.sol,capSol:x.capSol,solUsd,solUsdAt:solUsdTime,
    wallet:x.wallet,confirmed:true,feedHealthy:true}));
   t.capSol=x.capSol;t.capObserved=now;t.peakCapSol=Math.max(t.peakCapSol||0,x.capSol);t.tracking=true;if(t.startedTrackingAt===null)t.startedTrackingAt=now;t.paperSeq++;assess(t,now,true,side,x.capSol,null,x.sol);
  }
  emit();
 },270).unref?.();
}
setInterval(()=>{
 if(organic.expire(Date.now()))queueOrganicSave();
 observeFeedState();sync();writeDiagnosticSummary();writeOutcomeCheckpoints();
 recordMarketEvents(marketObservations.checkpoints(Date.now()));emit();
},1000).unref?.();
setInterval(()=>updateMarketSentiment(Date.now()),2500).unref?.();
// DR.2 background reads ONLY; throttle each candidate and honor provider health.
setInterval(()=>{void refreshRugRisk().catch(error=>{
  rugRiskWarning=rugRiskWarning||
   'DR2 risk refresh interrupted: '+String(error?.message||error).slice(0,90);
})},2500).unref?.();
function state(){
 const now=Date.now(),health=feedHealth(now);
 const plan=desiredPlan(now),desired=new Set(plan.mints);
 const allPinned=[...items.values()].filter(isPinned);
 const pinnedWaiting=allPinned.filter(t=>!desired.has(t.mint));
 const retries=allPinned.filter(t=>t.retryAfter>now);
 const uncoveredPaper=[...items.values()].filter(t=>t.paperStatus==='OPEN'&&!t.tracking);
 const uncoveredShadow=[...items.values()].filter(t=>t.shadowStatus==='OPEN'&&!t.tracking);
 const uncoveredFirstAlert=[...items.values()].filter(t=>t.firstAlertStatus==='OPEN'&&!t.tracking);
 const uncoveredSelective=[...items.values()].filter(t=>t.selectiveFirstAlertStatus==='OPEN'&&!t.tracking);
 const uncoveredV21=[...items.values()].filter(t=>t.selectiveV21Status==='OPEN'&&!t.tracking);
 const uncoveredRunnerHold=[...items.values()].filter(t=>t.runnerHoldStatus==='OPEN'&&!t.tracking);
 const uncoveredFirstRunner=[...items.values()].filter(t=>t.firstRunnerStatus==='OPEN'&&!t.tracking);
 const uncoveredEarlyCap=[...items.values()].filter(t=>t.earlyCapStatus==='OPEN'&&!t.tracking);
 const capacityInfo={
  slots:maxSubscriptions,discoveryPaused:health.discoveryPaused||health.status==='STALE',
  discoveryPauseReason:health.discoveryPaused||health.status==='STALE'?health.reason:null,
  recoveryProbeIntervalMs:feedProbeIntervalMs,lastRecoveryProbeAt:lastFeedProbeAt,
  discoveryReserveConfigured:discoveryReserve,
  discoveryReserveActive:plan.reservedForFreshLaunches,
  discoverySelected:plan.discoveryActive,
  discoveryWaiting:plan.discoveryWaiting,
  freshLaunchesWaiting:plan.freshnessWaiting,
  protectedTotal:plan.protectedTotal,protectedSelected:plan.protectedSelected,
  protectedWaiting:plan.protectedWaiting.length,
  agedPinnedWaiting:plan.agedPinnedWaiting,
  pinnedTotal:allPinned.length,
  pinnedSelected:allPinned.filter(t=>desired.has(t.mint)).length,
  pinnedWaiting:pinnedWaiting.length,retryingPinned:retries.length,
  pendingRequests:active.size-confirmed.size,confirmed:confirmed.size,
  unmonitoredOpenPaper:focusEnabled?0:uncoveredPaper.length,
  unmonitoredOpenShadow:focusEnabled?0:uncoveredShadow.length,
  unmonitoredOpenFirstAlert:uncoveredFirstAlert.length,
  unmonitoredOpenSelective:uncoveredSelective.length,
  unmonitoredOpenSelectiveV21:uncoveredV21.length,
  unmonitoredOpenRunnerHold:uncoveredRunnerHold.length,
  unmonitoredOpenFirstRunner:focusEnabled?0:uncoveredFirstRunner.length,
  unmonitoredOpenEarlyCap:uncoveredEarlyCap.length,
  warning:[
   health.status==='STALE'||health.status==='QUOTA_LIMITED'?health.reason:null,
   uncoveredEarlyCap.length?uncoveredEarlyCap.length+
    ' OPEN Early Cap Sniper positions have no confirmed trade coverage.':null,
   uncoveredRunnerHold.length?uncoveredRunnerHold.length+
    ' OPEN Runner Hold positions lack live trade coverage; stops and exits cannot be observed.':null,
   uncoveredFirstAlert.length?uncoveredFirstAlert.length+
    ' OPEN First Alert positions lack live trade coverage; a sell cannot trigger a simulated exit until observations resume.':null,
  uncoveredSelective.length?uncoveredSelective.length+
    ' OPEN selective positions lack trade observations; protective exits cannot be guaranteed.':null,
  uncoveredV21.length?uncoveredV21.length+
    ' OPEN 2.1 paper positions lack coverage; no executable exit guaranteed.':null,
   pinnedWaiting.length?pinnedWaiting.length+
    ' pinned Entries are awaiting provider capacity.':null,
   plan.protectedWaiting.length?plan.protectedWaiting.length+
    ' open/pending strategies cannot be monitored: all subscription slots are required.':null,
   plan.freshnessWaiting?plan.freshnessWaiting+
    ' new launches cannot receive initial trade samples because subscription slots are occupied.':null
  ].filter(Boolean).join(' · ')||null
 };
 const marketPulse=observedMarketPulse(items.values(),now,health.status);
 const recent=[...items.values()].reverse();
 // Always include provider-active/requested tokens even if >160 newer launches arrive.
 // The subscription lane must not drop a live monitor simply due to UI snapshot limits.
 const essential=recent.filter(t=>isPinned(t)||active.has(t.mint)||confirmed.has(t.mint));
 const essentialIds=new Set(essential.map(t=>t.mint));
 const visible=[...essential,...recent.filter(t=>!essentialIds.has(t.mint)).slice(0,160)];
 const tokens=visible.map(t=>{
  const decision=t.decision||analyzeToken(t,now,solUsd,rules);
  return {
   mint:t.mint,name:t.name,symbol:t.symbol,launched:t.launched,
   description:t.description,image:t.image,links:t.links,
   metadata:t.metadata,metadataError:t.metadataError,metadataSource:t.metadataSource,
   cap:t.capSol,capSol:t.capSol,capUsd:t.capSol!==null&&solUsd!==null?t.capSol*solUsd:null,
   capObserved:t.capObserved,quoteMint:t.quoteMint,tracking:t.tracking,
   creator:t.creator||null,creatorInitialBuySol:t.creatorInitialBuySol,
   stage:t.stage,decisionReason:t.decisionReason,
   intelligence:t.intelligence?{state:t.intelligence.state,reason:t.intelligence.reason,
    since:t.intelligence.since,firstRunnerAt:t.intelligence.firstRunnerAt,
    firstExitWarningAt:t.intelligence.firstExitWarningAt,
    metrics:t.intelligence.metrics}:null,
   shadowStatus:t.shadowStatus,
   earlyCapDiagnostic:t.earlyCapDiagnostic??null,
   paper:(()=>{
    const p=paperPositions.get(t.mint);
    const summary=paperSummary(p,t.capSol!==null&&solUsd!==null?
     t.capSol*solUsd:null,p?.ruleSnapshot||paperRules);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   shadow:(()=>{
    const p=shadowPositions.get(t.mint);
    const summary=shadowSummary(p,paperRules);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   runnerHold:(()=>{
    const p=runnerHoldPositions.get(t.mint);
    const summary=runnerHoldSummary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   firstRunner:(()=>{
    const p=firstRunnerPositions.get(t.mint);
    const summary=firstRunnerSummary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   earlyCap:(()=>{
    const p=earlyCapPositions.get(t.mint);
    const summary=earlyCapSummary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   firstAlert:(()=>{
    const p=firstAlertPositions.get(t.mint);
    const summary=firstAlertSummary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   selectiveV21:(()=>{
    const p=v21Positions.get(t.mint);
    const summary=selectiveV21Summary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   selectiveFirstAlert:(()=>{
    const p=selectivePositions.get(t.mint);
    const summary=selectiveFirstAlertSummary(p);
    return summary?{...summary,monitoring:coverageSummary(p,t,health.status)}:null;
   })(),
   paperDiagnostic:t.paperDiagnostic,
   entryPinnedAt:isPinned(t)?t.entryPinnedAt:null,
   entryDismissed:!!t.entryDismissed,
   firstSignal:t.firstSignal||null,
   coverage:{
    firstConfirmedAt:t.firstConfirmedAt,lastConfirmedAt:t.lastConfirmedAt,
    firstTradeAt:t.totals.firstObservedAt,
    launchToConfirmationMs:t.firstConfirmedAt===null?null:Math.max(0,t.firstConfirmedAt-t.launched),
    firstFiveSecondsUnobserved:t.firstConfirmedAt===null?null:t.firstConfirmedAt>t.launched+5000,
    confirmationTimeouts:t.confirmationTimeouts,subscriptionAttempts:t.subscriptionAttempts,
    gaps:t.coverageGaps,lastInterruptedAt:t.lastCoverageInterruptedAt,
    lastInterruptionReason:t.lastCoverageReason,
    caveat:'Stream only: trades before first confirmation or during disconnected periods are not backfilled'
   },
   entryStatus:isPinned(t)?(!t.tracking?'AWAITING STREAM':
    decision.dropPct>=rules.rugDropPct?'RISK ALERT':
    decision.qualified?'SIGNAL ACTIVE':'LONG-TERM MONITORING'):null,
   subscriptionStatus:t.tracking?(t.trades.length?'observed':'confirmed'):
    active.has(t.mint)?'requested':
    t.retryAfter>now?'retrying':
    isPinned(t)&&!desired.has(t.mint)?'waiting_capacity':
    t.stage==='QUEUED'?'queued':'inactive',
   decision:{...decision,flow:undefined},
   market:{...marketActivity(t.trades,now),totals:publicLedger(t.totals)},social:scoreEvidence(t.evidence,now)
  };
 });
 return {
  mode:demo?'DEMO':'LIVE',connected:demo||connected,authed:demo||authed,notice,launches,
  subscriptions:demo?[...items.values()].filter(t=>t.tracking).length:confirmed.size,trades:totalTrades,
  quota:{
   tier:process.env.PUMPDEV_TIER||'configured',limit:quota,localUsed:usage.count,localRemaining:Math.max(0,quota-usage.count),
   available:available(),reserve,resetAt:usage.cycleResetAt,
   enforcementEnabled:enforceLocalQuota,
   localQuotaReached:health.quotaEstimateReached,
   providerQuotaConfirmed:health.providerQuotaConfirmed,
   source:'local estimate; PumpDev dashboard is authoritative',
   note:'May differ if other apps share the key, provider drops events, or earlier usage was not observed.'
  },
  feed:health,price:{solUsd,at:solUsdTime,source:solUsdSource},marketPulse,
  marketObservations:{...marketObservations.summary(now),
   source:demo?'SYNTHETIC_DEMO':'RECEIVED_PUMPDEV_TRADE_SAMPLE',
   checkpointWarning:marketObservationRestoreWarning},
  marketSentiment:{...marketSentiment.status(),
   source:demo?'SYNTHETIC_DEMO':'OBSERVED_PUMPDEV_SUBSCRIPTION_SAMPLE',
   storageWarning:marketSentimentSaveWarning},
  activity:dashboardActivity.slice(-60).reverse(),
  capacity:capacityInfo,
  diagnostics:{...diagnosticCounters,summaryEveryMs:diagnosticSummaryMs},journal:journalState(),
  paper:paperStats(),shadow:summarizeShadowComparison(paperPositions,shadowPositions,shadowEnabled),
  firstAlert:summarizeFirstAlert(firstAlertPositions,paperPositions,firstAlertRules.enabled),
  sentimentResearch:buildSentimentStrategyReport({
   firstAlert:firstAlertPositions,selectiveFirstAlert:selectivePositions,
   selectiveV21:v21Positions
  }),
  firstAlertStudy:{...firstAlertStudy.summary(firstAlertPositions,12),
   storageWarning:firstAlertStudyRestoreWarning},
  dipDiscovery:{...dipDiscovery.summary({now,limit:20}),
   subscription:plan.highCapResearch,
   storageWarning:dipDiscoveryWarning},
  rugRisk:{...rugRisk.summary({now,discovery:dipDiscovery,limit:20,
   rpcConfigured:rugRpc.configured,rpcInvalidUrl:rugRpc.invalidConfiguredUrl}),
   storageWarning:rugRiskWarning},
  dipStructure:{...dipStructure.summary({now,limit:20}),
   storageWarning:dipStructureWarning},
  dipEntryResearch:{...dipEntryResearch.summary({now,limit:20}),
   storageWarning:dipEntryResearchWarning},
  dipPaper:{...dipPaper.summary({now,limit:18,includeClosedHistory:false}),
   storageWarning:dipPaperWarning},
  dipResearch:dipResearchReport(),
  dipForward:{...dipForwardReport(),storageWarning:dipForwardWarning},
  profitabilitySurvival:survivalReport(now),
  paperAccountFirstAlert:firstAlertPaperAccount(firstAlertPositions,firstAlertAccountRules),
  selectiveFirstAlert:summarizeSelectiveFirstAlert(selectivePositions,firstAlertPositions,selectiveRules.enabled),
  selectiveV21:summarizeSelectiveV21(v21Positions,firstAlertPositions,v21Rules.enabled),
  paperAccountV21:v21PaperAccount(v21Positions,v21AccountRules),
  config:{focusModeSource:'local .env when present; otherwise process environment',overriddenShellSettings:envOverrides},
  runnerHold:summarizeRunnerHold(runnerHoldPositions,firstAlertPositions,runnerHoldRules.enabled),
  firstRunner:summarizeFirstRunner(firstRunnerPositions,firstAlertPositions,firstRunnerRules.enabled),
  earlyCap:summarizeEarlyCap(earlyCapPositions,earlyCapRules.enabled),
  focus:{enabled:focusEnabled,entryMinUsd:rules.earlyMinUsd,entryMaxUsd:rules.entryMaxUsd,
   earlyCap:{enabled:false,retired:true},
   firstAlert:{enabled:firstAlertRules.enabled,
    strategyMode:'BASELINE',sniperEnabled:false,
    entryTimeoutMs:firstAlertRules.maxEntryWaitMs,
    source:'BASELINE_FOCUS_SIGNAL',
    fundedAccountEnabled:firstAlertAccountRules.enabled,
    entryStakeUsd:firstAlertRules.stakeUsd,
    startingBalanceUsd:firstAlertAccountRules.startingCashUsd,
    maxModeledPoolImpactPct:firstAlertAccountRules.maxFundedModeledImpactPct},
   runnerHold:{enabled:runnerHoldRules.enabled},
   selectiveFirstAlert:{enabled:selectiveRules.enabled,entryBuySol3s:selectiveRules.minBuySol3s,
    maxSpikePct3s:selectiveRules.maxSpikePct3s,entryTimeoutMs:selectiveRules.maxEntryWaitMs},
   selectiveV21:{enabled:v21Rules.enabled,entryStakeUsd:v21Rules.stakeUsd,
    profile:'ORIGINAL_2_1_RESTORED',source:'FIRST_ALERT_ONLY',
    // Shared original focused First Alert watchlist signal.
    baselineSignalSource:'ORIGINAL_FOCUSED_ENTRY_WATCH',
    baselineSignalBandUsd:[focusEntryMinUsd,focusEntryMaxUsd],
    originalDirectAndPullback:true,
    minQualityScore:v21Rules.minimumQualityScore,recoveryWindowMs:v21Rules.recoveryWindowMs,
    early:{enabled:v21Rules.earlyEnabled,retired:true,
     entryRangeUsd:[v21Rules.earlyMinFdvUsd,v21Rules.earlyMaxFdvUsd],
     minBuySol3s:v21Rules.earlyMinBuySol3s,
     minNetSol3s:v21Rules.earlyMinNetSol3s,
     minBuys3s:v21Rules.earlyMinBuys3s,
     minBuyers3s:v21Rules.earlyMinBuyers3s,
     maxSellBuyRatio:v21Rules.earlyMaxSellBuyRatio,
     confirmSpacingMs:v21Rules.earlyConfirmSpacingMs,
     maxWatchMs:v21Rules.earlyMaxWaitMs},
    continuation:{enabled:v21Rules.continuationEnabled,retired:true,
     entryRangeUsd:[v21Rules.continuationMinFdvUsd,v21Rules.continuationMaxFdvUsd],
     minBuySol3s:v21Rules.continuationMinBuySol3s,
     minNetSol3s:v21Rules.continuationMinNetBuySol3s,
     minBuys3s:v21Rules.continuationMinBuys3s,
     minBuyers3s:v21Rules.continuationMinBuyers3s,
     maxSellBuyRatio:v21Rules.continuationMaxSellBuyRatio,
     confirmSpacingMs:v21Rules.continuationConfirmSpacingMs}},
   activeStrategies:[
    ...(firstAlertRules.enabled?['firstAlert']:[]),
    ...(selectiveRules.enabled?['selectiveFirstAlert']:[]),
    ...(v21Rules.enabled?['selectiveV21']:[]),
    ...(runnerHoldRules.enabled?['runnerHold']:[]),
    ...(!focusEnabled&&paperRules.enabled?['primary']:[]),
    ...(!focusEnabled&&shadowEnabled?['shadow']:[]),
    ...(!focusEnabled&&firstRunnerRules.enabled?['firstRunner']:[])
   ],
   inactiveStrategies:['earlyCap',
    ...(!firstAlertRules.enabled?['firstAlert']:[]),
    ...(!selectiveRules.enabled?['selectiveFirstAlert']:[]),
    ...(!v21Rules.enabled?['selectiveV21']:[]),
    ...(!runnerHoldRules.enabled?['runnerHold']:[]),
    ...(focusEnabled||!paperRules.enabled?['primary']:[]),
    ...(focusEnabled||!shadowEnabled?['shadow']:[]),
    ...(focusEnabled||!firstRunnerRules.enabled?['firstRunner']:[])],
   inBandObserved:[...items.values()].filter(t=>t.tracking&&
    Number.isFinite(t.capSol)&&Number.isFinite(solUsd)&&
    t.capSol*solUsd>=rules.earlyMinUsd&&t.capSol*solUsd<=rules.entryMaxUsd).length,
   note:focusEnabled?'Focused watch band active; observed FDV is not an executable quote.':
    'Original nonfocused entry rules active; First Alert and selective research use the same alerts. Early Cap retired.'},
  strategyLab:buildStrategyLab({
   primary:paperPositions,shadow:shadowPositions,firstAlert:firstAlertPositions,
   selectiveFirstAlert:selectivePositions,selectiveV21:v21Positions,runnerHold:runnerHoldPositions,firstRunner:firstRunnerPositions,
   earlyCap:earlyCapPositions
  }),
  tradeQuality:tradeDedup.status(),
  rules:{entryMinUsd:rules.entryMinUsd,entryMaxUsd:rules.entryMaxUsd,
   earlyMinUsd:rules.earlyMinUsd,breakoutMaxUsd:rules.breakoutMaxUsd,
   absorptionMaxUsd:rules.absorptionMaxUsd,minBuySol:rules.minBuySol,
   minUniqueBuyers:rules.minUniqueBuyers},
  intelligenceRules:{fastEntryMinUsd:intelligenceRules.fastEntryMinUsd,
   fastEntryMaxUsd:intelligenceRules.fastEntryMaxUsd,
   targetMinUsd:intelligenceRules.targetMinUsd,targetMaxUsd:intelligenceRules.targetMaxUsd,
   minBuySol3s:intelligenceRules.runnerMinBuySol3s,
   fadeRatio:intelligenceRules.fadeCurrentToPriorRatio},
  pipeline:{
    launches:tokens.length,subscriptions:tokens.filter(t=>t.tracking).length,
    queued:tokens.filter(t=>t.stage==='QUEUED').length,
    entries:tokens.filter(t=>t.entryPinnedAt!==null&&!t.entryDismissed).length,
    rejected:tokens.filter(t=>t.stage==='REJECTED').length,
    expired:tokens.filter(t=>t.stage==='EXPIRED').length
  },
  tokens

 };
}
// Compact DIP-only payload. Do not serialize unrelated legacy accounts,
// old strategy research, token image metadata, or full journals to the browser.
function focusedDipView(now=Date.now()){
 const discovery=dipDiscovery.summary({now,limit:48});
 const structure=dipStructure.summary({now,limit:90});
 const entry=dipEntryResearch.summary({now,limit:12});
 const paper=dipPaper.summary({now,limit:10,includeClosedHistory:false});
 const safety=survivalReport(now),validation=dipForwardReport();
 const risk=rugRisk.summary({now,discovery:dipDiscovery,limit:75,
  rpcConfigured:rugRpc.configured,
  rpcInvalidUrl:rugRpc.invalidConfiguredUrl});
 const stages=new Map(structure.tokens.map(t=>[t.mint,t]));
 const risks=new Map(risk.records.map(t=>[t.mint,t]));
 const feed=feedHealth(now),journalStateNow=journalState();
 // Do not emit data: / javascript: / local network URLs supplied by token metadata.
 // Images are cosmetic and MUST never affect the research feed or risk decisions.
 const publicImage=t=>{
  if(typeof t?.image!=='string'||t.image.length>900)return null;
  try{
   const u=new URL(t.image);
   if(u.protocol!=='https:'||!u.hostname||u.username||u.password)return null;
   const host=u.hostname.toLowerCase();
   if(host==='localhost'||host==='127.0.0.1'||host==='::1'||
      host.endsWith('.local')||host.startsWith('[')||
      /^(?:10|127|0|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\./.test(host))
    return null;
   return u.href;
  }catch{return null}
 };
 const safeSeries=points=>points.slice(-36).filter(x=>
  Number.isFinite(x?.fdvUsd)&&x.fdvUsd>0&&Number.isFinite(x?.at))
  .map(x=>({at:x.at,fdvUsd:x.fdvUsd}));
 // Never visually connect two observed trade segments separated by a feed gap.
 const coveredTrades=t=>(Array.isArray(t?.trades)?t.trades:[])
  .filter(x=>!Number.isFinite(t?.lastCoverageInterruptedAt)||
   x.at>t.lastCoverageInterruptedAt);
 const compactToken=t=>{
  const trades=coveredTrades(t);
  const fiveSecond=rollup(trades,5000,now);
  const thirtySecond=rollup(trades,30000,now);
  const pricePath=trades.filter(x=>Number.isFinite(x?.capSol)&&x.capSol>0&&
   Number.isFinite(x?.at)&&x.at>=now-120000).slice(-36)
   .map(x=>({at:x.at,capSol:x.capSol}));
  return {
   mint:t.mint,name:t.name,symbol:t.symbol,imageUrl:publicImage(t),
   launchedAt:t.launched,
   observedFdvUsd:Number.isFinite(t.capSol)&&Number.isFinite(solUsd)&&solUsd>0?
    t.capSol*solUsd:null,
   stage:t.stage,coveredAt:t.totals?.lastObservedAt??null,
   peakObservedFdvUsd:Number.isFinite(t.peakCapSol)&&Number.isFinite(solUsd)?
    t.peakCapSol*solUsd:null,
   tracking:!!t.tracking,confirmed:confirmed.has(t.mint),
   requested:active.has(t.mint),coverageGaps:t.coverageGaps,
   pricePath,
   thirtySecond:{
    buys:thirtySecond.buys,sells:thirtySecond.sells,
    buySol:thirtySecond.buySol,sellSol:thirtySecond.sellSol,
    buyers:thirtySecond.buyers,
    capChangePct:thirtySecond.capChangePct,
    volumeComplete:thirtySecond.volumeComplete
   },
   fiveSecond:{
    buys:fiveSecond.buys,sells:fiveSecond.sells,
    buyers:fiveSecond.buyers,
    buySol:fiveSecond.buySol,sellSol:fiveSecond.sellSol,
    buyShare:fiveSecond.buyShare,
    tps:fiveSecond.tps,capChangePct:fiveSecond.capChangePct,
    volumeComplete:fiveSecond.volumeComplete
   },
   rejectionReason:t.stage==='REJECTED'?
    String(t.decisionReason||'').slice(0,110):null
  };
 };
 const freshLaunches=[...items.values()]
  .filter(t=>Number.isFinite(t.launched)&&t.launched<=now)
  .sort((a,b)=>b.launched-a.launched).slice(0,18).map(compactToken);
 const monitoring=[...items.values()]
  .filter(t=>confirmed.has(t.mint)||active.has(t.mint)||t.tracking)
  .sort((a,b)=>Number(b.tracking)-Number(a.tracking)||
   (b.totals?.lastObservedAt??0)-(a.totals?.lastObservedAt??0))
  .slice(0,18).map(compactToken);
 // "Entries" are DR.4 observed candidate hypotheses, NOT buy orders.
 // Do not reintroduce losing First Alert/Selective legacy signals.
 const researchEntries=entry.groups.filter(g=>
  g.status==='ACTIVE'||Object.values(g.models||{}).some(m=>
   m?.status==='OBSERVED'))
  .sort((a,b)=>(b.lastAt??b.at??0)-(a.lastAt??a.at??0))
  .slice(0,18).map(g=>({
   mint:g.mint,name:items.get(g.mint)?.name??null,
   symbol:items.get(g.mint)?.symbol??null,
   imageUrl:publicImage(items.get(g.mint)),
   pricePath:safeSeries(dipDiscovery.records.get(g.mint)?.samples||[]),
   fiveSecond:items.has(g.mint)?rollup(coveredTrades(items.get(g.mint)),5000,now):null,
   at:g.lastAt??g.at??null,
   observedFdvUsd:Number.isFinite(g.lastFdvUsd)?
    g.lastFdvUsd:g.reclaimFdvUsd,
   structuralScreen:g.structuralScreen,
   status:g.status,depthPct:g.depthPct,
   modelEvidence:Object.values(g.models||{})
    .filter(m=>m?.status==='OBSERVED').map(m=>m.model)
  }));
 const fxAgeMs=Number.isFinite(solUsdTime)?Math.max(0,now-solUsdTime):null;
 return {
  version:1,view:'DIP_RECLAIM_ONLY',at:now,
  mode:demo?'SYNTHETIC_DEMO':'RESEARCH',
  realOrdersEnabled:false,verifiedRealFills:0,
  legacyNewEntriesEnabled,
  subscriptionHygiene:subscriptionHygiene.snapshot(now,15),
  organicVolumeExpansion:organic.summary(10),
  executionEvidence:executionEvidenceReport(now),
  pipeline:{
   totalLaunches:launches,
   activeSubscriptions:confirmed.size,
   requestedSubscriptions:active.size,
   researchEntriesTotal:entry.counts.currentActive,
   launches:freshLaunches,
   subscriptions:monitoring,
   entries:researchEntries,
   note:'Entries represent observational DIP RECLAIM hypotheses, not orders. Launches and subscriptions are live provider observations.'
  },
  feed:{status:feed.status,reason:feed.reason,confirmed:confirmed.size,
   tracking:active.size,capacity:maxSubscriptions,
   lastTradeAt:feed.lastTradeAt,
   newEntriesPaused:feed.newEntriesPaused},
  journal:{healthy:journalStateNow.healthy===true,
   hasKnownGaps:journalStateNow.hasKnownGaps===true,
   queued:journalStateNow.queued??null,
   writeFailures:journalStateNow.writeFailures??null},
  fx:{solUsd:Number.isFinite(solUsd)?solUsd:null,
   source:solUsdSource,ageMs:fxAgeMs,
   fresh:fxAgeMs!==null&&fxAgeMs<=90000},
  counters:{
   observedHighCap:discovery.counts.observedHighCap,
   eligibleHighCap:discovery.counts.eligible,
   activeSetups:entry.counts.currentActive,
   proposedSetups:entry.counts.proposed,
   modeledEntries:paper.metrics.modeledEntries,
   modeledClosed:paper.metrics.modeledClosed,
   unresolved:paper.metrics.unresolved,
   blocked:paper.metrics.blocked,
   coverageGaps:structure.counts.interruptions,
   liveQualifiedModels:0
  },
  candidates:discovery.tokens.map(t=>{
   const s=stages.get(t.mint)||null,r=risks.get(t.mint)||null;
   return {
    mint:t.mint,name:t.name,symbol:t.symbol,
    imageUrl:publicImage(items.get(t.mint)),
    fdvUsd:t.lastObservedFdvUsd,peakFdvUsd:t.peakObservedFdvUsd,
    pricePath:safeSeries(t.latestSegmentSamples||[]),
    fiveSecond:items.has(t.mint)?
     rollup(coveredTrades(items.get(t.mint)),5000,now):null,
    eligible:t.eligible,coveredAt:t.lastCoveredAt,
    coverageStatus:t.coverageStatus,coverageGaps:t.coverageGaps,
    drawdownPct:t.segmentDrawdownPct,recoveryPct:t.segmentRecoveryPct,
    stage:s?.stage||'NOT_OBSERVED',
    activeEpisode:s?.activeEpisode?{
     id:s.activeEpisode.id||null,
     status:s.activeEpisode.status||null
    }:null,
    risk:r?.riskStatus||'UNKNOWN',
    riskFlags:(r?.riskFlags||[]).slice(0,3),
    riskLastCheckedAt:r?.latestChainScanAt??null
   };
  }),
  models:safety.models.map(x=>({
   model:x.model,status:x.status,attempts:x.attemptedModelCandidates,
   completed:x.modeledCompleted,blocked:x.blocked,
   unresolved:x.unresolved,open:x.open,
   stressNetUsd:x.modeledClosedStressNetUsd,
   writeoffScenarioUsd:x.pessimisticWriteoffScenarioUsd,
   entryCoveragePct:x.modeledEntryCoveragePct,
   failedGates:Object.entries(x.survivalGates||{})
    .filter(([,v])=>v!==true).map(([k])=>k),
   forwardStatus:validation.models?.[x.model]?.status||'UNKNOWN'
  })),
  currentPositions:paper.positions.map(p=>({
   id:p.id,mint:p.mint,model:p.model,status:p.status,
   openedAt:p.entryAt,stakeUsd:p.stakeUsd,
   modeledNetUsd:p.status==='CLOSED'?p.modeledNetUsd:null
  })),
  researchControls:{minModeledCloses:safety.controls?.minCompleted??null},
  evidence:{
   quoteBackedRoundTrips:0,realProfitVerified:false,
   modeledOnly:true,forwardLockedAt:validation.lockedAt,
   forwardQuarantine:validation.quarantinedReason,
   qualificationProblems:safety.problems.slice(0,8),
   storageWarnings:[dipPaperWarning,dipForwardWarning,
    dipDiscoveryWarning,dipStructureWarning,dipEntryResearchWarning,
    rugRiskWarning].filter(Boolean)
  }
 };
}
function reply(res,code,obj){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))}
const assets=new Map([['/','focus.html'],['/focus.js','focus.js'],['/focus.css','focus.css'],['/app.js','app.js'],['/app.css','app.css'],
 ['/sentiment-timeline.js','sentiment-timeline.js'],['/terminal-dashboard.js','terminal-dashboard.js'],
 ['/terminal-theme.css','terminal-theme.css'],
 ['/sentiment-study.js','sentiment-study.js'],['/sentiment-study.css','sentiment-study.css'],
 ['/dip-discovery.js','dip-discovery.js'],['/dip-discovery.css','dip-discovery.css'],
 ['/rug-risk.js','rug-risk.js'],['/rug-risk.css','rug-risk.css'],
 ['/dip-structure.js','dip-structure.js'],['/dip-structure.css','dip-structure.css'],
 ['/dip-entry-research.js','dip-entry-research.js'],['/dip-entry-research.css','dip-entry-research.css'],
 ['/dip-strategy-lab.js','dip-strategy-lab.js'],['/dip-strategy-lab.css','dip-strategy-lab.css']]);
function dipCsvCell(v){
 const raw=v==null?'':Array.isArray(v)?v.join('|'):String(v);
 const safe=/^\s*[=+@\-]/.test(raw)&&
  !/^\s*-?\d+(?:\.\d+)?$/.test(raw)?"'"+raw:raw;
 return '"'+safe.replaceAll('"','""')+'"';
}
function dipCsvReply(res,name,columns,rows){
 res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
  'Content-Disposition':'attachment; filename="'+name+'"',
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 return res.end([columns.map(dipCsvCell).join(','),
  ...rows.map(x=>x.map(dipCsvCell).join(','))].join('\n'));
}
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
createServer(async(req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(req.method==='GET'&&assets.has(u.pathname)){
  const f=assets.get(u.pathname),type=f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html';
  res.writeHead(200,{...headers,'Content-Type':type+'; charset=utf-8'});
  return res.end(readFileSync(new URL('./public/'+f,import.meta.url)));
 }
 if(req.method==='GET'&&u.pathname==='/api/focus')return reply(res,200,focusedDipView());
 if(req.method==='GET'&&u.pathname==='/api/execution-evidence')
  return reply(res,200,executionEvidenceReport());
 if(req.method==='GET'&&u.pathname==='/api/health')
  return reply(res,200,{ok:true,mode:demo?'demo':'live',connected:demo||connected,feed:feedHealth(),journal:journalState(),tradeQuality:tradeDedup.status()});
 if(req.method==='GET'&&u.pathname==='/api/state')return reply(res,200,state());
 if(req.method==='GET'&&u.pathname==='/api/market-sentiment')
  return reply(res,200,{...marketSentiment.status(),
   source:demo?'SYNTHETIC_DEMO':'OBSERVED_PUMPDEV_SUBSCRIPTION_SAMPLE',
   storageWarning:marketSentimentSaveWarning});
 if(req.method==='GET'&&u.pathname==='/api/market-sentiment/study'){
  const maps={firstAlert:firstAlertPositions,
   selectiveFirstAlert:selectivePositions,selectiveV21:v21Positions};
  const format=u.searchParams.get('format');
  if(format==='csv'){
   const scope=u.searchParams.get('scope');
   if(scope!==null&&!['decisions','regimes'].includes(scope))
    return reply(res,400,{error:'scope must be decisions or regimes'});
   const csv=scope==='decisions'?sentimentDecisionCsv(maps):
    sentimentStudyCsv(buildSentimentStrategyReport(maps));
   const name=scope==='decisions'?'sentiment-signal-decisions.csv':
    'sentiment-regime-cohorts.csv';
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="'+name+'"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end(csv);
  }
  if(format!==null&&format!=='json')
   return reply(res,400,{error:'format must be json or csv'});
  return reply(res,200,buildSentimentStrategyReport(maps));
 }
 if(req.method==='GET'&&u.pathname==='/api/rug-risk'){
  const now=Date.now(),mint=u.searchParams.get('mint');
  const report=rugRisk.summary({now,discovery:dipDiscovery,
   limit:rugRisk.rules.maxRecords,
   rpcConfigured:rugRpc.configured,rpcInvalidUrl:rugRpc.invalidConfiguredUrl});
  if(mint!==null){
   if(!isValidMint(mint))return reply(res,400,{error:'Valid mint required'});
   const result=rugRisk.records.has(mint)?
    rugRisk.assess(mint,{now,discovery:dipDiscovery.records.get(mint)}):null;
   if(!result)return reply(res,404,{error:'No DR2 risk evidence for this mint'});
   return reply(res,200,result);
  }
  if(u.searchParams.get('format')==='csv'){
   const headings=['mint','risk_status','risk_flags','cautions','unknowns',
    'rpc_at','token_program','mint_authority_active','freeze_authority_active',
    'token_extensions','top1_account_pct','top10_account_pct',
    'creator_sells_60s_sol','creator_sell_share',
    'provider_reserve_usd','modelled_50_usd_sell_impact_pct',
    'entry_approved','exit_verified'];
   const cell=v=>{
    const raw=v==null?'':String(v);
    const safe=/^\s*[=+@\-]/.test(raw)&&!/^-[0-9.]+$/.test(raw)?
     "'"+raw:raw;
    return '"'+safe.replaceAll('"','""')+'"';
   };
   const rows=report.records.map(t=>[
    t.mint,t.riskStatus,t.riskFlags.join('|'),t.cautions.join('|'),
    t.unknowns.join('|'),t.latestChainScanAt,t.authority?.tokenProgram,
    !!t.authority?.mintAuthority,!!t.authority?.freezeAuthority,
    (t.authority?.extensions||[]).join('|'),t.holders?.top1Pct,
    t.holders?.top10Pct,t.flow?.creatorSellSol,t.flow?.creatorSellShare,
    t.liquidity?.reserveQuoteUsd,t.liquidity?.modeledSellImpactPct,
    t.entryApproved,t.exitVerified].map(cell).join(','));
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="rug-risk-dr2.csv"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end([headings.map(cell).join(','),...rows].join('\n'));
  }
  if(u.searchParams.has('format')&&u.searchParams.get('format')!=='json')
   return reply(res,400,{error:'Unsupported format'});
  return reply(res,200,{...report,storageWarning:rugRiskWarning});
 }
 // R.9 independent, read-only survival audit. Never authorizes orders.
 if(req.method==='GET'&&u.pathname==='/api/profitability-survival'){
  const format=u.searchParams.get('format')||'json';
  if(format!=='json'&&format!=='csv')
   return reply(res,400,{error:'Unsupported format'});
  const report=survivalReport();
  if(format==='csv')
   return dipCsvReply(res,'meme-profitability-survival-r9.csv',
    ['model','status','attempted','blocked','pending','modeled_entries',
     'modeled_closed','unresolved','open','modeled_entry_coverage_pct',
     'distinct_days','closed_stress_net_usd',
     'pessimistic_writeoff_scenario_usd','day_block_lower_95_usd',
     'verified_round_trips','live_approved'],
    report.models.map(x=>[
     x.model,x.status,x.attemptedModelCandidates,x.blocked,x.pending,
     x.modeledEntries,x.modeledCompleted,x.unresolved,x.open,
     x.modeledEntryCoveragePct,x.distinctUtcDays,
     x.modeledClosedStressNetUsd,x.pessimisticWriteoffScenarioUsd,
     x.dailyStressResampling.lower95UsdPerDay,
     x.verifiedExecutableRoundTrips,false
    ]));
  return reply(res,200,report);
 }
 // Independent DR.5–DR.8 read-only data; no action or order endpoints.
 if(req.method==='GET'&&u.pathname==='/api/dip-paper'){
  const format=u.searchParams.get('format')||'json',now=Date.now();
  if(format!=='json'&&format!=='csv')
   return reply(res,400,{error:'Unsupported format'});
  const report=dipPaper.summary({now,limit:100,includeClosedHistory:false});
  if(format==='csv'){
   const rows=[...dipPaper.positions.values()].map(p=>[
    p.id,p.mint,p.groupId,p.model,p.status,
    p.confirmationAt,p.entryAt,p.entryFdvUsd,p.stakeUsd,
    p.exits?.length||0,p.terminalAt,p.terminalReason,
    p.modeledNetUsd,p.stressNetUsd,
    p.entryExecution?.status,p.exitEvidenceUnavailable||false,
    false,false]);
   return dipCsvReply(res,'dip-paper-dr5.csv',
    ['position_id','mint','episode_id','model','status',
     'confirmation_at','entry_at','entry_fdv_usd','stake_usd',
     'modeled_exit_count','terminal_at','exit_reason',
     'model_only_net_usd','stress_model_net_usd',
     'entry_evidence_status','exit_evidence_unavailable',
     'real_order','verified_fill'],rows);
  }
  return reply(res,200,{...report,storageWarning:dipPaperWarning});
 }
 if(req.method==='GET'&&u.pathname==='/api/dip-research-analysis'){
  const format=u.searchParams.get('format')||'json';
  if(format!=='json'&&format!=='csv')
   return reply(res,400,{error:'Unsupported format'});
  const result=dipResearchReport();
  if(format==='csv')
   return dipCsvReply(res,'dip-model-comparison-dr7.csv',
    ['model','closed_modeled','blocked','unresolved',
     'net_model_usd','stress_net_usd','mean_model_usd','mean_stress_usd',
     'bootstrap_low_95_usd','stress_bootstrap_low_95_usd',
     'win_rate_pct','drawdown_pct','net_without_largest_win_usd',
     'verified_fills','qualified_profitable_edge'],
    result.models.map(x=>[
     x.model,x.closed,x.blocked,x.unresolved,x.totalModelNetUsd,
     x.totalStressNetUsd,x.meanNetUsd,x.meanStressNetUsd,
     x.bootstrapMean.lower95Usd,x.bootstrapStressMean.lower95Usd,
     x.winRatePct,x.maxModeledDrawdownPct,
     x.netWithoutLargestWinUsd,0,false]));
  return reply(res,200,result);
 }
 if(req.method==='GET'&&u.pathname==='/api/dip-forward-validation'){
  const format=u.searchParams.get('format')||'json';
  if(format!=='json'&&format!=='csv')
   return reply(res,400,{error:'Unsupported format'});
  const result=dipForwardReport();
  if(format==='csv'){
   const rows=Object.values(result.models).map(m=>[
    m.model,m.status,result.lockedAt,result.configHash,
    m.acceptedClosed,m.entryCount,m.blockedCount,m.unresolvedCount,
    m.distinctUtcDays,m.modeledEntryCoveragePct,m.unresolvedPct,
    m.descriptiveStats.meanStressNetUsd,
    m.descriptiveStats.bootstrapStressMean.lower95Usd,
    m.descriptiveStats.maxModeledDrawdownPct,
    ...Object.values(m.gates),false]);
   return dipCsvReply(res,'dip-forward-validation-dr8.csv',
    ['model','status','registered_at','config_hash',
     'closed_model_only','entries','blocked','unresolved','days',
     'modeled_entry_coverage_pct','unresolved_pct','stress_mean_usd',
     'stress_bootstrap_low_95_usd','model_drawdown_pct',
     ...Object.keys(Object.values(result.models)[0]?.gates||{}),
     'live_trade_approved'],rows);
  }
  return reply(res,200,{...result,storageWarning:dipForwardWarning});
 }
 if(req.method==='GET'&&u.pathname==='/api/dip-entry-research'){
  const now=Date.now(),mint=u.searchParams.get('mint');
  if(mint!==null){
   if(!isValidMint(mint))return reply(res,400,{error:'Valid mint required'});
   const found=[...dipEntryResearch.groups.values()]
    .filter(x=>x.mint===mint).sort((a,b)=>b.at-a.at);
   if(!found.length)return reply(res,404,{error:'No DR4 research evidence for mint'});
   return reply(res,200,{mint,researchOnly:true,controlsTrading:false,
    entryApproved:false,groups:found.slice(0,40),
    events:dipEntryResearch.events.filter(e=>e.mint===mint).slice(-60)});
  }
  const result=dipEntryResearch.summary({now,limit:50});
  if(u.searchParams.get('format')==='csv'){
   const headings=['event_id','at','mint','event_type','episode_id',
    'source_segment','structural_screen','depth_pct','reclaim_fdv_usd',
    'reclaim_low_fdv_usd','reclaim_peak_fdv_usd','model',
    'model_status','model_observed_fdv_usd','group_status',
    'risk_at_reclaim','risk_at_event','critical_risk_flags',
    'risk_unknowns','action','paper_entry','entry_approved'];
   const csvCell=x=>{
    const v=x==null?'':String(x);
    const safe=/^\s*[=+@\-]/.test(v)&&
     !/^\s*-?\d+(?:\.\d+)?$/.test(v)?"'"+v:v;
    return '"'+safe.replaceAll('"','""')+'"';
   };
   const rows=dipEntryResearch.events.map(e=>[
    e.id,e.at,e.mint,e.type,e.episodeId,e.sourceSegment,
    e.structuralScreen,e.depthPct,e.reclaimFdvUsd,e.lowFdvUsd,
    e.peakFdvUsd,e.model,e.modelStatus,e.observedFdvUsd,
    e.status,e.riskAtReclaim?.classification,
    e.riskAtObservation?.classification,
    e.riskAtObservation?.riskFlags?.join('|'),
    e.riskAtObservation?.unknowns?.join('|'),
    e.action,e.paperEntry,e.entryApproved].map(csvCell).join(','));
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="dip-entry-models-dr4.csv"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end([headings.map(csvCell).join(','),...rows].join('\n'));
  }
  if(u.searchParams.has('format')&&u.searchParams.get('format')!=='json')
   return reply(res,400,{error:'Unsupported format'});
  return reply(res,200,{...result,storageWarning:dipEntryResearchWarning});
 }
 if(req.method==='GET'&&u.pathname==='/api/dip-structure'){
  const now=Date.now(),mint=u.searchParams.get('mint');
  if(mint!==null){
   if(!isValidMint(mint))return reply(res,400,{error:'Valid mint required'});
   const r=dipStructure.records.get(mint);
   if(!r)return reply(res,404,{error:'No DR3 covered structure evidence for this mint'});
   const report=dipStructure.summary({now,limit:dipStructure.rules.maxRecords});
   const record=report.tokens.find(x=>x.mint===mint);
   return reply(res,200,{researchOnly:true,controlsTrading:false,
    mint,record:record??null,
    episodes:r.episodes,
    recentEvents:dipStructure.events.filter(e=>e.mint===mint).slice(-50),
    note:'Receipt-order observed structure. No buy/sell signals or real fills.'});
  }
  const report=dipStructure.summary({now,limit:100});
  if(u.searchParams.get('format')==='csv'){
   const headings=['event_id','at','mint','type','source_segment',
    'episode_id','depth_threshold_pct','depth_pct','impulse_pct',
    'peak_fdv_usd','low_fdv_usd','rebound_pct',
    'observed_flow','rug_status_asof','risk_flags','risk_unknowns',
    'research_only','action'];
   const safe=x=>{
    const v=x==null?'':String(x);
    const protectedCell=/^\s*[=+@\-]/.test(v)&&
     !/^\s*-?\d+(?:\.\d+)?$/.test(v)?"'"+v:v;
    return '"'+protectedCell.replaceAll('"','""')+'"';
   };
   const rows=dipStructure.events.map(x=>[
    x.id,x.at,x.mint,x.type,x.sourceSegment,
    x.episodeId,x.thresholdPct,x.depthPct,
    x.advancePct,x.peakFdvUsd??x.highFdvUsd,
    x.lowFdvUsd,x.reboundPct,
    x.flowEvidence?.classification??x.sellFlowWeakeningProxy,
    x.riskAsOf?.status,x.riskAsOf?.flags?.join('|'),
    x.riskAsOf?.unknowns?.join('|'),x.researchOnly,x.action
   ].map(safe).join(','));
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="dip-pullback-events-dr3.csv"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end([headings.map(safe).join(','),...rows].join('\n'));
  }
  if(u.searchParams.has('format')&&u.searchParams.get('format')!=='json')
   return reply(res,400,{error:'Unsupported format'});
  return reply(res,200,{...report,storageWarning:dipStructureWarning});
 }
 if(req.method==='GET'&&u.pathname==='/api/dip-discovery'){
  const result={...dipDiscovery.summary({now:Date.now(),limit:100}),
   storageWarning:dipDiscoveryWarning};
  if(u.searchParams.get('format')==='csv'){
   const headings=['mint','name','symbol','band','last_fdv_usd',
    'peak_fdv_usd','last_covered_at','coverage_status','gaps',
    'eligible','first_above_15k_at','15k_crossed_at','30k_crossed_at',
    '60k_crossed_at','100k_crossed_at','segment_drawdown_pct',
    'segment_recovery_pct','accepted_trades','rejected_trades'];
   const cell=x=>{
    const raw=x==null?'':String(x),escaped=/^\s*[=+@\-]/.test(raw)?
     "'"+raw:raw;
    return '"'+escaped.replaceAll('"','""')+'"';
   };
   const allObserved=dipDiscovery.summary({now:Date.now(),
    limit:dipDiscovery.rules.maxRecords}).tokens;
   const rows=allObserved.map(t=>[
    t.mint,t.name,t.symbol,t.latestBand,t.lastObservedFdvUsd,
    t.peakObservedFdvUsd,t.lastCoveredAt,t.coverageStatus,t.coverageGaps,
    t.eligible,t.firstAbove15kAt,
    t.crossings[15000]?.at,t.crossings[30000]?.at,
    t.crossings[60000]?.at,t.crossings[100000]?.at,
    t.segmentDrawdownPct,t.segmentRecoveryPct,
    t.acceptedTrades,t.rejectedTrades].map(cell).join(','));
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="dip-discovery-dr1.csv"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end([headings.map(cell).join(','),...rows].join('\n'));
  }
  if(u.searchParams.has('format')&&u.searchParams.get('format')!=='json')
   return reply(res,400,{error:'Unsupported format'});
  return reply(res,200,result);
 }
 if(req.method==='GET'&&u.pathname==='/api/market-observations'){
  const rawLimit=u.searchParams.get('limit');
  const parsed=rawLimit===null?50:Number(rawLimit);
  if(!Number.isSafeInteger(parsed)||parsed<1||parsed>200)
   return reply(res,400,{error:'limit must be an integer from 1 to 200'});
  return reply(res,200,{
   ...marketObservations.summary(),source:demo?'SYNTHETIC_DEMO':'RECEIVED_PUMPDEV_TRADE_SAMPLE',
   checkpointWarning:marketObservationRestoreWarning,
   recentLaunches:marketObservations.recentTokens({limit:parsed})
  });
 }
 if(req.method==='GET'&&u.pathname==='/api/first-alert-study'){
  const response=firstAlertStudy.summary(firstAlertPositions,80);
  if(u.searchParams.get('format')==='csv'){
   const columns=['variant','mint','name','creator','alertAt','status',
    'priorNameClosed','priorNameWins','priorNameLosses',
    'priorCreatorClosed','priorCreatorWins','priorCreatorLosses',
    'alertFdvUsd','entryFdvUsd','realizedProxyPnlUsd',
    'baselineStatus','baselinePnlUsd','filterReasons'];
   const esc=value=>{
    const raw=value==null?'':String(value);
    const safeValue=/^[=+\-@\t\r]/.test(raw)?'\''+raw:raw;
    return '"'+safeValue.replaceAll('"','""')+'"';
   };
   const rows=[];
   for(const variant of FIRST_ALERT_STUDY_VARIANTS)
    for(const p of firstAlertStudy.positions[variant].values()){
     const b=firstAlertPositions.get(p.mint),e=p.evidenceAtSignal||{};
     rows.push([variant,p.mint,e.name??'',e.creatorKey??'',p.alertAt,
      p.status,e.priorNameClosed??0,e.priorNameWins??0,e.priorNameLosses??0,
      e.priorCreatorClosed??0,e.priorCreatorWins??0,e.priorCreatorLosses??0,
      p.alertFdvUsd??'',p.entryFdvUsd??'',
      p.status==='CLOSED'?p.realizedProxyPnlUsd:'',
      b?.status??'',b?.status==='CLOSED'?b.realizedProxyPnlUsd:'',
      (p.filterReasons||[]).join('|')].map(esc).join(','));
    }
   res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="first-alert-filter-study.csv"',
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   return res.end([columns.join(','),...rows].join('\n'));
  }
  return reply(res,200,response);
 }
 if(req.method==='GET'&&u.pathname==='/api/trades'){
  const maps={primary:paperPositions,shadow:shadowPositions,
   firstAlert:firstAlertPositions,selectiveFirstAlert:selectivePositions,selectiveV21:v21Positions,runnerHold:runnerHoldPositions,
   firstRunner:firstRunnerPositions,earlyCap:earlyCapPositions};
  const query=Object.fromEntries(u.searchParams);
  try{
   if(query.format==='csv'){
    const csv=tradeHistoryCsv(maps,{query,tokens:items});
    const name='meme-radar-'+(query.strategy||'all')+'-trades.csv';
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8',
     'Content-Disposition':'attachment; filename="'+name+'"',
     'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    return res.end(csv);
   }
   return reply(res,200,listTradeHistory(maps,{query,tokens:items}));
  }catch(error){
   if(error instanceof RangeError)return reply(res,400,{error:error.message});
   return reply(res,500,{error:'Trade history unavailable'});
  }
 }
 if(req.method==='GET'&&u.pathname==='/api/replay'){
  const mint=u.searchParams.get('mint');
  if(!isValidMint(mint))return reply(res,400,{error:'Valid Solana mint required'});
  try{
   const summary=await replayMint(mint,{directory:journal?.directory||'.data/journal',maxCandles:1500});
   if(!summary.observations.events)return reply(res,404,{error:'No recorded events for this mint'});
   return reply(res,200,summary);
  }catch(error){
   return reply(res,500,{error:'Replay failed: '+safe(String(error?.message||error),150)});
  }
 }
 if(req.method==='GET'&&u.pathname==='/api/events'){
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
  res.write('data: {}\n\n');listeners.add(res);req.on('close',()=>listeners.delete(res));return;
 }
 if(req.method==='POST'&&u.pathname==='/api/entries/dismiss'){
  if(req.headers['content-type']?.split(';')[0]?.trim()!=='application/json'||
   req.headers['x-meme-radar-action']!=='dismiss-entry')
   return reply(res,415,{error:'Requires JSON request from local dashboard'});
  let input='';for await(const chunk of req){
   input+=chunk;if(input.length>1000)return reply(res,413,{error:'Request too large'});
  }
  let mint;try{mint=JSON.parse(input)?.mint}catch{return reply(res,400,{error:'Invalid JSON'})}
  if(typeof mint!=='string'||mint.length>80)return reply(res,400,{error:'Invalid mint'});
  const t=items.get(mint);
  if(!isPinned({mint})&&!pinnedEntries.has(mint))return reply(res,404,{error:'Entry not found'});
  const at=Date.now();
  record({type:'entry_dismiss',mint,at,reason:'manual_dismiss',
   firstSignal:t?.firstSignal||null});
  // Apply the end-of-monitoring transition to ALL ledgers, even when
  // the token itself is missing from the recent observations snapshot.
  // OPEN means unsold/UNRESOLVED; no fabricated exit fill or profit.
  if(t?.tracking)coverageGap(t,at,'entry_dismissed');
  const affectedStrategies=dismissStrategyPositions(mint,at);
  pinnedEntries.delete(mint);dismissedEntries.add(mint);
  if(t){
   const previous=t.stage;
   t.entryDismissed=true;t.entryPinnedAt=null;t.stage='EXPIRED';
   t.decisionReason='Manually dismissed from Entries; trade monitoring stopped';
   if(previous!=='EXPIRED')record({type:'stage_transition',mint,at:Date.now(),
    from:previous,to:'EXPIRED',reason:t.decisionReason});
   t.decision=null;t.tracking=false;
   updateSignal(t,at);
  }
  if(active.has(mint)){
   record({type:'subscription_closed',mint,at:Date.now(),
    reason:'entry_dismiss',wasConfirmed:confirmed.has(mint)});
   send('unsubscribeTokenTrade',[mint]);
  }
  active.delete(mint);confirmed.delete(mint);requestedAt.delete(mint);
  saveEntries();saveSnapshot();sync();emit();
  return reply(res,200,{ok:true,mint,affectedStrategies});
 }
 if(req.method==='POST'&&u.pathname==='/api/evidence'){
  let b='';for await(const c of req){b+=c;if(b.length>12000)return reply(res,413,{error:'Too large'})}
  try{
   const x=JSON.parse(b),t=items.get(x.mint),e=x.event;
   if(!t)return reply(res,404,{error:'Unknown mint'});
   const at=Date.parse(e.observedAt);
   if(!e||!['x','telegram','other'].includes(e.source)||
    typeof e.url!=='string'||!/^https:\/\//.test(e.url)||
    !Number.isFinite(at)||at>Date.now()||Date.now()-at>3600000)
    return reply(res,400,{error:'Requires a valid, recent HTTPS source'});
   // Submitted flags are claims, never server-confirmed verification.
   t.evidence.push({id:safe(e.id,130),source:e.source,verified:false,
    independent:false,submittedClaimVerified:e.verified===true,
    url:safe(e.url,500),observedAt:at,engagement:Number(e.engagement)||0,
    verification:'USER_SUBMITTED_UNVERIFIED'});
   t.evidence=t.evidence.slice(-80);emit();
   return reply(res,202,{ok:true,verification:'USER_SUBMITTED_UNVERIFIED',
    note:'Not independently verified; does not count toward verified social score'});
  }catch{return reply(res,400,{error:'Invalid JSON'})}
 }
 reply(res,404,{error:'Not found'});
}).listen(port,'127.0.0.1',function(){console.log('MEME Radar research engine http://127.0.0.1:'+this.address().port)});
