import test from 'node:test';
import assert from 'node:assert/strict';
import {RugRiskEngine,DEFAULT_RUG_RISK_RULES}
 from '../rug-risk-intelligence.mjs';
import {TOKEN_PROGRAM_ID} from '../onchain-risk-provider.mjs';
const T=1800000000000;
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const creator='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const another='CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const goodDiscovery={coverageStatus:'CONFIRMED',lastCoveredAt:T,
 segmentDrawdownPct:2};
const providerReserve={receivedAt:T,quoteMint:'So11111111111111111111111111111111111111112',
 solUsd:100,quoteContextResolved:true,isCanonicalPool:true,
 canonicalPool:'PoolA',observedMint:mint,
 poolQuoteReservesUi:30,poolBaseReservesUi:1000000};
const chain=(fields={})=>({
 mint,scannedAt:T-10,source:'SOLANA_RPC_CONFIRMED',
 authority:{status:'VERIFIED_MINT_DATA',mint,slot:123456,
  tokenProgram:'SPL_TOKEN',mintAuthority:null,freezeAuthority:null,
  extensionReview:'NOT_APPLICABLE',flags:[],extensions:[]},
 holders:{status:'ACCOUNT_BALANCES_OBSERVED',slot:123458,
  top1Pct:15,top5Pct:35,top10Pct:40,
  poolAccountsExcluded:false,beneficialOwnersResolved:false},
 partialErrors:[],complete:true,...fields
});
const make=()=>new RugRiskEngine();

test('absent source evidence is INCOMPLETE, never SAFE or entry-approved',()=>{
 const risk=make();
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'INCOMPLETE');
 assert.equal(a.entryApproved,false);
 assert.equal(a.exitVerified,false);
 assert.equal(a.rugProbability,null);
 assert.ok(a.unknowns.includes('NO_RISK_OBSERVATIONS'));
 const stats=risk.summary({now:T});
 assert.equal(stats.controlsTrading,false);
 assert.equal(stats.entryApproved,false);
});
test('only covered, feed-healthy observed trades are counted; no linked-wallet inference',()=>{
 const risk=make();
 assert.equal(risk.observeTrade({mint,at:T,side:'sell',sol:10,
  wallet:creator,creator,confirmed:false,feedHealthy:true}),false);
 assert.equal(risk.records.size,0);
 assert.equal(risk.unverifiedTrades,1);
 const r=risk.observeTrade({mint,at:T,side:'buy',sol:.5,
  wallet:another,creator,confirmed:true,feedHealthy:true});
 assert.equal(r,true);
 const obs=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(obs.flow.count,1);
 assert.equal(obs.flow.creatorSells,0);
 assert.equal(obs.flow.creatorAddressKnown,true);
 assert.equal(obs.relatedWalletsVerified,false);
 assert.ok(obs.unknowns.includes('CREATOR_TRADE_FLOW_INCOMPLETE'));
});
test('observed creator selling with a crash flags risk but does not claim proven rug',()=>{
 const risk=make();
 for(let i=0;i<4;i++)risk.observeTrade({
  mint,at:T-3000+i*900,side:'sell',
  wallet:i===3?another:creator,sol:i===3?1:2,
  creator,confirmed:true,feedHealthy:true
 });
 risk.observeTrade({mint,at:T-50,side:'buy',wallet:another,
  sol:.5,creator,confirmed:true,feedHealthy:true});
 const d={...goodDiscovery,segmentDrawdownPct:35};
 const a=risk.assess(mint,{now:T,discovery:d});
 assert.equal(a.flow.creatorSellSol,6);
 assert.equal(a.flow.creatorSellShare,0.8571);
 assert.equal(a.riskStatus,'HIGH_RISK');
 assert.ok(a.riskFlags.includes('HEAVY_CREATOR_SELLING_DURING_DRAWDOWN'));
 assert.ok(a.cautions.includes('OBSERVED_CREATOR_ADDRESS_SELLS'));
 assert.equal(a.entryApproved,false);
 const healthy=risk.assess(mint,{now:T,discovery:{...d,segmentDrawdownPct:5}});
 assert.ok(!healthy.riskFlags.includes('HEAVY_CREATOR_SELLING_DURING_DRAWDOWN'));
 assert.equal(healthy.riskStatus,'CAUTION');
});
test('unknown sell amounts cannot be converted into false volume-complete creator shares',()=>{
 const risk=make();
 for(let i=0;i<3;i++)risk.observeTrade({
  mint,at:T+i*100,side:'sell',wallet:creator,creator,
  sol:i===1?null:4,confirmed:true,feedHealthy:true
 });
 const a=risk.assess(mint,{now:T+300,discovery:{
  ...goodDiscovery,lastCoveredAt:T+300,segmentDrawdownPct:50}});
 assert.equal(a.flow.volumeComplete,false);
 assert.equal(a.flow.creatorSellSol,null);
 assert.equal(a.flow.creatorSellShare,null);
 assert.equal(a.riskStatus,'INCOMPLETE');
});
test('mint/freeze rights and dangerous Token-2022 features trigger observed high-risk flags',()=>{
 const risk=make();
 risk.acceptOnchain(mint,chain({
  authority:{...chain().authority,mintAuthority:creator,freezeAuthority:creator,
   flags:['MINT_AUTHORITY_ACTIVE','FREEZE_AUTHORITY_ACTIVE',
    'TOKEN_2022_PERMANENTDELEGATE']}
 }),T);
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'HIGH_RISK');
 assert.ok(a.riskFlags.includes('MINT_AUTHORITY_ACTIVE'));
 assert.ok(a.riskFlags.includes('FREEZE_AUTHORITY_ACTIVE'));
 assert.ok(a.riskFlags.includes('TOKEN_2022_PERMANENTDELEGATE'));
 assert.equal(a.entryApproved,false);
});
test('large token-account balance is CAUTION not falsely identified as creator-wallet ownership',()=>{
 const risk=make();
 risk.acceptOnchain(mint,chain({
  holders:{...chain().holders,top1Pct:88,top10Pct:92}
 }),T);
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'CAUTION');
 assert.ok(a.cautions.includes('TOP_TOKEN_ACCOUNT_CONCENTRATION_HIGH'));
 assert.equal(a.holders.poolAccountsExcluded,false);
 assert.equal(a.relatedWalletsVerified,false);
});
test('provider canonical pool reserves only support a modeled $50 sell impact',()=>{
 const risk=make();
 risk.observeTrade({mint,at:T,side:'buy',wallet:another,
  sol:.3,creator,confirmed:true,feedHealthy:true,
  executionEvidence:providerReserve});
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.liquidity.status,'MODEL_ONLY');
 assert.equal(a.liquidity.reserveQuoteUsd,3000);
 assert.equal(a.liquidity.executableSellVerified,false);
 assert.equal(a.liquidity.modeledNotionalUsd,50);
 assert.ok(a.liquidity.modeledSellImpactPct>1);
 assert.ok(a.unknowns.includes('EXECUTABLE_SELL_ROUTE_UNVERIFIED'));
 const stale=risk.assess(mint,{now:T+30000,discovery:goodDiscovery});
 assert.equal(stale.liquidity.status,'UNKNOWN');
 assert.equal(stale.exitVerified,false);
});
test('tiny reported pool reserves raise caution, never a verified exit result',()=>{
 const risk=make();
 risk.observeTrade({mint,at:T,side:'buy',wallet:another,
  sol:.3,creator,confirmed:true,feedHealthy:true,
  executionEvidence:{...providerReserve,poolQuoteReservesUi:2}});
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'CAUTION');
 assert.equal(a.liquidity.reserveQuoteUsd,200);
 assert.ok(a.cautions.includes('MODELLED_THIN_EXIT_LIQUIDITY'));
 assert.equal(a.exitVerified,false);
});
test('no flags observed in checked fields is not an approval or a rug probability',()=>{
 const risk=make();
 risk.acceptOnchain(mint,chain(),T);
 for(let i=0;i<3;i++)risk.observeTrade({
  mint,at:T-300+i*100,side:'buy',
  wallet:another,creator,sol:.5,confirmed:true,feedHealthy:true,
  executionEvidence:{...providerReserve,receivedAt:T-300+i*100}
 });
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'NO_CRITICAL_FLAGS_OBSERVED');
 assert.equal(a.entryApproved,false);
 assert.equal(a.exitVerified,false);
 assert.equal(a.rugProbability,null);
 assert.ok(a.unknowns.includes('RELATED_WALLET_OWNERSHIP_UNVERIFIED'));
});
test('RPC retry budget, atomic checkpoint and restart revoke stale flow continuity',()=>{
 const risk=make();
 assert.equal(risk.markScanStarted(mint,T),true);
 assert.equal(risk.markScanStarted(mint,T+500),false);
 risk.markScanFailure(mint,T+1000,'RPC_HTTP_429');
 assert.equal(risk.markScanStarted(mint,T+1001),false);
 risk.acceptOnchain(mint,chain(),T+2000);
 assert.equal(risk.markScanStarted(mint,T+2001),false);
 risk.observeTrade({mint,at:T+2500,side:'sell',wallet:creator,
  creator,sol:3,confirmed:true,feedHealthy:true,
  executionEvidence:{...providerReserve,receivedAt:T+2500}});
 const checkpoint=JSON.parse(JSON.stringify(risk.serialize({savedAt:T+3000})));
 const restored=RugRiskEngine.restore(checkpoint);
 assert.equal(restored.scansStarted,1);
 assert.equal(restored.scansFailed,1);
 assert.equal(restored.scansCompleted,1);
 assert.equal(restored.records.get(mint).flow.length,1);
 assert.equal(restored.scanTimes.length,1);
 restored.markRestart(T+3500);
 assert.equal(restored.records.get(mint).flow.length,0);
 assert.equal(restored.records.get(mint).lastPool,null);
 assert.ok(restored.records.get(mint).onchain!==null);
 assert.throws(()=>RugRiskEngine.restore({version:9,records:[]}));
});
test('record caps and hourly scan budget bound resource use',()=>{
 const risk=new RugRiskEngine({maxTradesPerMint:10,maxScansPerHour:2});
 for(let i=0;i<20;i++)risk.observeTrade({
  mint,at:T+i*100,side:'buy',wallet:another,creator,
  sol:.2,confirmed:true,feedHealthy:true});
 assert.equal(risk.records.get(mint).flow.length,10);
 assert.equal(risk.markScanStarted(mint,T+3000),true);
 assert.equal(risk.markScanStarted(another,T+3001),true);
 assert.equal(risk.markScanStarted(mint,T+3002),false);
 assert.equal(risk.markScanStarted(another,T+3606000),true);
 assert.ok(risk.scanTimes.length<=2);
});
test('incomplete on-chain data cannot be promoted to verified mint safety',()=>{
 const risk=make();
 risk.acceptOnchain(mint,{
  ...chain(),authority:{status:'UNKNOWN',reason:'MINT_PARSER_UNVERIFIED'},
  holders:{status:'UNKNOWN',reason:'RPC_HTTP_429'},complete:false
 },T);
 const a=risk.assess(mint,{now:T,discovery:goodDiscovery});
 assert.equal(a.riskStatus,'INCOMPLETE');
 assert.ok(a.unknowns.includes('MINT_AUTHORITY_UNKNOWN'));
 assert.ok(a.unknowns.includes('TOP_TOKEN_ACCOUNTS_UNKNOWN'));
 assert.equal(a.entryApproved,false);
});
