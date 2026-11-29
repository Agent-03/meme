// DR.2: independent, forward-only rug RISK evidence ledger.
// This module NEVER enables entries, quotes, sells, funds, or wallet actions.
// "No flags observed" is not proof of safety; creator ownership and route
// execution remain unverified without independent on-chain/venue tracing.
import {reserveAssessment} from './execution.mjs';

export const RUG_RISK_VERSION=1;
export const DEFAULT_RUG_RISK_RULES=Object.freeze({
 enabled:true,flowWindowMs:60000,flowRetentionMs:180000,
 maxRecords:1200,maxTradesPerMint:200,
 rpcMaxAgeMs:180000,reserveMaxAgeMs:25000,
 minRecentTrades:3,creatorCautionSellSol:1.25,
 creatorHighRiskSellSol:5,creatorHighRiskSellShare:.7,
 creatorHighRiskDrawdownPct:25,
 lowQuoteReserveUsd:350,highModeledExitImpactPct:10,
 topAccountWarningPct:75,
 maxScansPerHour:100,rpcRecheckMs:120000,rpcErrorRetryMs:60000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const safe=x=>typeof x==='string'?x.slice(0,120):null;
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const round=x=>Math.round((x+Number.EPSILON)*10000)/10000;
const categories=new Set(['HIGH_RISK','CAUTION','INCOMPLETE','NO_CRITICAL_FLAGS_OBSERVED']);
const initial=(mint,at,creator)=>({
 mint,createdAt:at,creator:safe(creator),
 lastFlowAt:null,lastPoolAt:null,flow:[],
 lastPool:null,onchain:null,onchainAt:null,
 nextScanAt:0,lastScanError:null,lastScanAttemptAt:null,
 scanAttempts:0,scanCompleted:0
});
function observedFlow(p,now,rules){
 const rows=p.flow.filter(x=>finite(x.at)&&x.at<=now&&
  x.at>=now-rules.flowWindowMs);
 const buys=rows.filter(x=>x.side==='buy'),
  sells=rows.filter(x=>x.side==='sell');
 const validAmount=rows.filter(x=>finite(x.sol)&&x.sol>=0);
 const sum=arr=>round(arr.reduce((n,x)=>n+(x.sol||0),0));
 const knownSell=sells.filter(x=>finite(x.sol)&&x.sol>=0);
 const knownBuy=buys.filter(x=>finite(x.sol)&&x.sol>=0);
 const creatorWallet=typeof p.creator==='string'&&p.creator.length>=32;
 const creatorSells=creatorWallet?knownSell.filter(x=>x.wallet===p.creator):[];
 const creatorBuys=creatorWallet?knownBuy.filter(x=>x.wallet===p.creator):[];
 const sellSol=sum(knownSell),creatorSellSol=sum(creatorSells);
 const completeVolume=validAmount.length===rows.length;
 return {
  source:'RECEIVED_COVERED_TRADES_ONLY',windowMs:rules.flowWindowMs,
  observedAt:p.lastFlowAt,count:rows.length,
  buys:buys.length,sells:sells.length,
  knownVolumeTrades:validAmount.length,volumeComplete:completeVolume,
  buySol:completeVolume?sum(knownBuy):null,
  sellSol:completeVolume?sellSol:null,
  uniqueObservedBuyWallets:new Set(buys.map(x=>x.wallet).filter(Boolean)).size,
  creatorAddressKnown:creatorWallet,creatorSells:creatorSells.length,
  creatorBuys:creatorBuys.length,
  creatorSellSol:creatorWallet&&completeVolume?creatorSellSol:null,
  creatorSellShare:creatorWallet&&completeVolume&&sellSol>0?
   round(creatorSellSol/sellSol):null,
  sourceStatus:rows.length>=rules.minRecentTrades&&completeVolume&&creatorWallet?
   'OBSERVED_PARTIAL_WALLETS':'INSUFFICIENT',
  caveat:'Exact creator ADDRESS match only. Linked wallets, off-feed trades and beneficial ownership are UNKNOWN.'
 };
}
function poolRisk(p,now,r){
 const x=p.lastPool;
 if(!x||!finite(p.lastPoolAt)||now-p.lastPoolAt>r.reserveMaxAgeMs||
  now<p.lastPoolAt)
  return {status:'UNKNOWN',reason:'FRESH_PROVIDER_POOL_RESERVES_UNAVAILABLE',
   modeledSellImpactPct:null,reserveQuoteUsd:null,
   executableSellVerified:false};
 const reserve=reserveAssessment(x);
 if(!reserve.available)return {status:'UNKNOWN',reason:reserve.reason,
  modeledSellImpactPct:null,reserveQuoteUsd:null,
  executableSellVerified:false};
 const orderUsd=50,quote=reserve.quoteReserveUsd;
 return {
  status:'MODEL_ONLY',reason:'HYPOTHETICAL_POOL_RESERVE_SCENARIO',
  at:p.lastPoolAt,pool:reserve.pool,
  modeledNotionalUsd:orderUsd,reserveQuoteUsd:round(quote),
  modeledSellImpactPct:round(100*orderUsd/(quote+orderUsd)),
  stressModeledSellImpactPct:round(100*orderUsd/(quote*.5+orderUsd)),
  executableSellVerified:false,quoteContext:'PROVIDER_REPORTED',
  caveat:'Constant-product approximate $50 SELL impact against reported reserves; no swap simulation, router, fees, transfer restrictions, pool ownership or actual executable quote verified.'
 };
}
export class RugRiskEngine{
 constructor(rules={}){
  this.rules={...DEFAULT_RUG_RISK_RULES,...rules};
  const r=this.rules;
  if(typeof r.enabled!=='boolean'||!finite(r.flowWindowMs)||
   !finite(r.flowRetentionMs)||r.flowRetentionMs<r.flowWindowMs||
   !Number.isSafeInteger(r.maxRecords)||r.maxRecords<20||
   !Number.isSafeInteger(r.maxTradesPerMint)||r.maxTradesPerMint<10||
   !positive(r.rpcMaxAgeMs)||!positive(r.reserveMaxAgeMs)||
   !Number.isSafeInteger(r.minRecentTrades)||r.minRecentTrades<1||
   !positive(r.creatorCautionSellSol)||!positive(r.creatorHighRiskSellSol)||
   !finite(r.creatorHighRiskSellShare)||r.creatorHighRiskSellShare<=0||
   r.creatorHighRiskSellShare>1||
   !positive(r.creatorHighRiskDrawdownPct)||
   !positive(r.lowQuoteReserveUsd)||!positive(r.highModeledExitImpactPct)||
   !positive(r.topAccountWarningPct)||r.topAccountWarningPct>100||
   !Number.isSafeInteger(r.maxScansPerHour)||r.maxScansPerHour<1||
   !positive(r.rpcRecheckMs)||!positive(r.rpcErrorRetryMs))
   throw Error('Invalid DR.2 rug-risk rules');
  this.records=new Map();this.scansStarted=0;this.scansCompleted=0;
  this.scansFailed=0;this.coveredTrades=0;this.unverifiedTrades=0;
  this.scanTimes=[];this.startedAt=null;this.restoredAt=null;
 }
 ensure(mint,now,creator=null){
  if(!mintOK(mint)||!finite(now))return null;
  let p=this.records.get(mint);
  if(!p){p=initial(mint,now,creator);this.records.set(mint,p);}
  if(!p.creator&&safe(creator))p.creator=safe(creator);
  if(!finite(this.startedAt))this.startedAt=now;
  return p;
 }
 observeTrade({mint,at,side,wallet=null,sol=null,creator=null,
  confirmed=false,feedHealthy=false,executionEvidence=null}={}){
  if(!this.rules.enabled||!mintOK(mint)||!finite(at)||
   !['buy','sell'].includes(side))return false;
  if(!confirmed||!feedHealthy){
   this.unverifiedTrades++;return false;
  }
  const p=this.ensure(mint,at,creator);
  if(!p)return false;
  const trade={at,side,wallet:safe(wallet),sol:finite(sol)&&sol>=0?sol:null};
  p.flow.push(trade);p.lastFlowAt=at;this.coveredTrades++;
  p.flow=p.flow.filter(x=>x.at>=at-this.rules.flowRetentionMs)
   .slice(-this.rules.maxTradesPerMint);
  if(executionEvidence){
   const reserve=reserveAssessment(executionEvidence);
   if(reserve.available&&finite(executionEvidence.receivedAt)&&
    executionEvidence.receivedAt===at){
    p.lastPool={
     receivedAt:at,quoteMint:executionEvidence.quoteMint,
     solUsd:executionEvidence.solUsd,
     quoteContextResolved:true,isCanonicalPool:true,
     canonicalPool:executionEvidence.canonicalPool,
     observedMint:executionEvidence.observedMint,
     baseMint:executionEvidence.baseMint,
     poolQuoteReservesUi:executionEvidence.poolQuoteReservesUi,
     poolBaseReservesUi:executionEvidence.poolBaseReservesUi
    };
    p.lastPoolAt=at;
   }
  }
  this.prune(at);return true;
 }
 acceptOnchain(mint,result,now=Date.now()){
  const p=this.ensure(mint,now);
  if(!p||!result||result.mint!==mint||
   !finite(result.scannedAt)||result.scannedAt>now)return false;
  p.onchain=structuredClone(result);p.onchainAt=now;
  p.lastScanError=result.partialErrors?.length?
   result.partialErrors.slice(0,4).map(x=>safe(x)):null;
  p.lastScanAttemptAt=now;p.scanCompleted++;this.scansCompleted++;
  p.nextScanAt=now+this.rules.rpcRecheckMs;
  return true;
 }
 markScanFailure(mint,at,reason){
  const p=this.ensure(mint,at);
  if(!p)return false;
  p.lastScanAttemptAt=at;p.lastScanError=[safe(reason)||'RPC_UNKNOWN_ERROR'];
  p.nextScanAt=at+this.rules.rpcErrorRetryMs;
  this.scansFailed++;return true;
 }
 markRestart(now=Date.now()){
  for(const p of this.records.values()){
   // Provider coverage and order-flow continuity never survive a restart.
   // Keep read-only historical evidence but stop treating past trades or
   // pool reserves as recent, independent observations after reconnect.
   p.flow=[];p.lastFlowAt=null;p.lastPool=null;p.lastPoolAt=null;
  }
  this.restoredAt=now;
 }
 markScanStarted(mint,at){
  const p=this.ensure(mint,at);
  if(!p)return false;
  this.scanTimes=this.scanTimes.filter(t=>at-t<3600000&&at>=t);
  if(this.scanTimes.length>=this.rules.maxScansPerHour||
   at<(p.nextScanAt??0))return false;
  this.scanTimes.push(at);p.scanAttempts++;
  p.lastScanAttemptAt=at;this.scansStarted++;
  p.nextScanAt=at+this.rules.rpcErrorRetryMs;
  return true;
 }
 assess(mint,{now=Date.now(),discovery=null}={}){
  const p=this.records.get(mint);
  const base={
   mint,at:now,researchOnly:true,controlsTrading:false,
   entryApproved:false,exitVerified:false,
   rugProbability:null,relatedWalletsVerified:false,
   riskStatus:'INCOMPLETE',riskFlags:[],cautions:[],unknowns:[],
   authority:null,holders:null,flow:null,liquidity:null,
   latestChainScanAt:null,lastScanError:null,
   note:'A missing risk flag does NOT prove the token is safe. No trades are gated or enabled by this phase.'
  };
  if(!p){base.unknowns=['NO_RISK_OBSERVATIONS'];return base;}
  base.lastScanError=p.lastScanError;
  const chain=p.onchain,chainFresh=!!chain&&
   finite(p.onchainAt)&&now>=p.onchainAt&&now-p.onchainAt<=this.rules.rpcMaxAgeMs;
  const authority=chainFresh?chain.authority:null,holders=chainFresh?chain.holders:null;
  base.authority=authority;base.holders=holders;
  base.latestChainScanAt=p.onchainAt;
  base.flow=observedFlow(p,now,this.rules);
  base.liquidity=poolRisk(p,now,this.rules);
  if(!chainFresh)base.unknowns.push(chain?'ONCHAIN_SNAPSHOT_STALE':'RPC_NOT_YET_VERIFIED');
  if(!authority||authority.status!=='VERIFIED_MINT_DATA')
   base.unknowns.push('MINT_AUTHORITY_UNKNOWN');
  if(authority?.extensionReview==='UNKNOWN')
   base.unknowns.push('TOKEN_2022_EXTENSIONS_UNVERIFIED');
  if(!holders||holders.status!=='ACCOUNT_BALANCES_OBSERVED')
   base.unknowns.push('TOP_TOKEN_ACCOUNTS_UNKNOWN');
  if(base.flow.sourceStatus!=='OBSERVED_PARTIAL_WALLETS')
   base.unknowns.push('CREATOR_TRADE_FLOW_INCOMPLETE');
  if(base.liquidity.status!=='MODEL_ONLY')
   base.unknowns.push('SELL_LIQUIDITY_UNVERIFIED');
  if(discovery?.coverageStatus!=='CONFIRMED'||
   !finite(discovery?.lastCoveredAt)||now-discovery.lastCoveredAt>30000)
   base.unknowns.push('LIVE_TOKEN_COVERAGE_UNCONFIRMED_OR_STALE');
  if(authority?.mintAuthority)base.riskFlags.push('MINT_AUTHORITY_ACTIVE');
  if(authority?.freezeAuthority)base.riskFlags.push('FREEZE_AUTHORITY_ACTIVE');
  for(const flag of authority?.flags||[]){
   if(flag.startsWith('TOKEN_2022_')&&!flag.includes('UNPARSED')&&
    !flag.includes('UNREVIEWED')&&!flag.includes('PARTIAL'))
    base.riskFlags.push(flag);
  }
  if(base.flow.creatorSellSol!==null&&
   base.flow.creatorSellSol>=this.rules.creatorCautionSellSol){
   base.cautions.push('OBSERVED_CREATOR_ADDRESS_SELLS');
   const drawdown=discovery?.segmentDrawdownPct;
   if(base.flow.creatorSellSol>=this.rules.creatorHighRiskSellSol&&
    base.flow.creatorSellShare!==null&&
    base.flow.creatorSellShare>=this.rules.creatorHighRiskSellShare&&
    finite(drawdown)&&drawdown>=this.rules.creatorHighRiskDrawdownPct)
    base.riskFlags.push('HEAVY_CREATOR_SELLING_DURING_DRAWDOWN');
  }
  if(holders?.top1Pct!==null&&
   holders?.top1Pct>=this.rules.topAccountWarningPct)
   base.cautions.push('TOP_TOKEN_ACCOUNT_CONCENTRATION_HIGH');
  if(base.liquidity.status==='MODEL_ONLY'&&
   (base.liquidity.reserveQuoteUsd<this.rules.lowQuoteReserveUsd||
    base.liquidity.modeledSellImpactPct>=this.rules.highModeledExitImpactPct))
   base.cautions.push('MODELLED_THIN_EXIT_LIQUIDITY');
  // Always disclose the two structural unknowns, even on high quality RPC:
  // token-account ownership and a verifiably executable sell route.
  base.unknowns.push('RELATED_WALLET_OWNERSHIP_UNVERIFIED');
  base.unknowns.push('EXECUTABLE_SELL_ROUTE_UNVERIFIED');
  base.riskFlags=[...new Set(base.riskFlags)];
  base.cautions=[...new Set(base.cautions)];
  base.unknowns=[...new Set(base.unknowns)];
  if(base.riskFlags.length)base.riskStatus='HIGH_RISK';
  else if(base.cautions.length)base.riskStatus='CAUTION';
  else if(base.unknowns.some(x=>x!=='RELATED_WALLET_OWNERSHIP_UNVERIFIED'&&
   x!=='EXECUTABLE_SELL_ROUTE_UNVERIFIED'))base.riskStatus='INCOMPLETE';
  else base.riskStatus='NO_CRITICAL_FLAGS_OBSERVED';
  if(!categories.has(base.riskStatus))base.riskStatus='INCOMPLETE';
  return base;
 }
 prune(now=Date.now()){
  for(const [mint,p]of this.records)if(finite(p.lastFlowAt)&&
   now-p.lastFlowAt>6*3600000&&
   (!finite(p.onchainAt)||now-p.onchainAt>6*3600000))
   this.records.delete(mint);
  if(this.records.size<=this.rules.maxRecords)return;
  const arr=[...this.records.values()].sort((a,b)=>
   Math.max(b.lastFlowAt??0,b.onchainAt??0)-
   Math.max(a.lastFlowAt??0,a.onchainAt??0));
  const keep=new Set(arr.slice(0,this.rules.maxRecords).map(x=>x.mint));
  for(const mint of this.records.keys())if(!keep.has(mint))this.records.delete(mint);
 }
 summary({now=Date.now(),discovery=null,limit=25,
  rpcConfigured=false,rpcInvalidUrl=false}={}){
  const observed=[...this.records.values()].map(p=>this.assess(p.mint,{
   now,discovery:discovery?.records?.get(p.mint)||null
  }));
  const counts={highRisk:0,caution:0,incomplete:0,noCriticalFlagsObserved:0};
  for(const a of observed){
   if(a.riskStatus==='HIGH_RISK')counts.highRisk++;
   else if(a.riskStatus==='CAUTION')counts.caution++;
   else if(a.riskStatus==='INCOMPLETE')counts.incomplete++;
   else counts.noCriticalFlagsObserved++;
  }
  observed.sort((a,b)=>Number(b.riskStatus==='HIGH_RISK')-
   Number(a.riskStatus==='HIGH_RISK')||
   (b.latestChainScanAt??0)-(a.latestChainScanAt??0)||
   a.mint.localeCompare(b.mint));
  return {version:RUG_RISK_VERSION,phase:'DR2_RUG_RISK_INTELLIGENCE',
   researchOnly:true,enabled:this.rules.enabled,
   controlsTrading:false,entryApproved:false,
   rpc:{configured:rpcConfigured,invalidUrl:rpcInvalidUrl,
    note:rpcConfigured?'Bounded read-only Solana RPC requests; third-party endpoint limits apply':
     'No Solana RPC configured. Mint authority and token-account concentrations remain UNKNOWN.'},
   counts:{monitored:this.records.size,...counts,
    coveredTrades:this.coveredTrades,unverifiedTrades:this.unverifiedTrades,
    scansStarted:this.scansStarted,scansCompleted:this.scansCompleted,
    scansFailed:this.scansFailed},
   records:observed.slice(0,Math.max(1,Math.min(this.rules.maxRecords,limit))),
   caveats:[
    'Rug risk is not measurable as a validated probability with current evidence.',
    'Creator sells are only observed exact launch-creator address trades in the monitored feed.',
    'Largest RPC token accounts are NOT distinct owners; pool/custody exclusions and linked wallets unresolved.',
    'Provider-reported pool reserves permit a scenario model, NOT a real sell quote or execution guarantee.',
    'A no-flags result never approves a trade; all new Dip Reclaim entries remain disabled.'
   ]};
 }
 serialize({savedAt=Date.now()}={}){
  this.prune(savedAt);
  return {version:RUG_RISK_VERSION,savedAt,
   rulesAtCapture:{...this.rules},startedAt:this.startedAt,
   counts:{scansStarted:this.scansStarted,scansCompleted:this.scansCompleted,
    scansFailed:this.scansFailed,coveredTrades:this.coveredTrades,
    unverifiedTrades:this.unverifiedTrades},
   scanTimes:this.scanTimes.filter(x=>finite(x)&&savedAt>=x&&
    savedAt-x<3600000),records:[...this.records.values()]};
 }
 static restore(saved,rules={}){
  if(saved?.version!==RUG_RISK_VERSION||!finite(saved.savedAt)||
   !Array.isArray(saved.records))throw Error('Invalid DR.2 rug-risk checkpoint');
  const engine=new RugRiskEngine(rules);
  for(const raw of saved.records){
   if(!mintOK(raw?.mint))continue;
   const p=initial(raw.mint,raw.createdAt??saved.savedAt,raw.creator);
   Object.assign(p,raw);
   p.flow=Array.isArray(raw.flow)?raw.flow.filter(x=>
    finite(x?.at)&&['buy','sell'].includes(x.side))
    .slice(-engine.rules.maxTradesPerMint):[];
   p.lastPool=raw.lastPool&&typeof raw.lastPool==='object'?raw.lastPool:null;
   p.onchain=raw.onchain&&raw.onchain.mint===raw.mint?raw.onchain:null;
   engine.records.set(p.mint,p);
  }
  for(const k of Object.keys(saved.counts||{}))
   if(k in engine&&Number.isSafeInteger(saved.counts[k])&&
    saved.counts[k]>=0)engine[k]=saved.counts[k];
  engine.scanTimes=Array.isArray(saved.scanTimes)?
   saved.scanTimes.filter(x=>finite(x)&&saved.savedAt>=x&&
    saved.savedAt-x<3600000).slice(-engine.rules.maxScansPerHour):[];
  engine.startedAt=finite(saved.startedAt)?saved.startedAt:saved.savedAt;
  engine.restoredAt=saved.savedAt;
  engine.prune(saved.savedAt);
  return engine;
 }
}
