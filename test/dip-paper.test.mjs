import test from 'node:test';
import assert from 'node:assert/strict';
import {DipPaperEngine} from '../dip-paper.mjs';
const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const T=1800000000000;
const SOL='So11111111111111111111111111111111111111112';
const ev=(at,pool='POOL')=>({receivedAt:at,quoteMint:SOL,solUsd:100,
 observedTradeSol:1,observedTradeSide:'buy',
 quoteContextResolved:true,isCanonicalPool:true,
 canonicalPool:pool,observedMint:M,baseMint:M,
 poolQuoteReservesUi:20,poolBaseReservesUi:1500000});
const models=['FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'];
const attempt=(engine,model='FLOW_RECLAIM',opts={})=>
 engine.receiveModelEvents([{
  id:999,type:'dip_entry_model_observed',at:T,
  observedFdvUsd:16000,model,mint:M,groupId:'G',
  sourceSegment:1,structuralScreen:'WITHIN_EXPERIMENT',
  riskAtObservation:{classification:'INCOMPLETE_RISK_CONTEXT'},
  ...opts
 }]);
const tick=(engine,i,fdv=16000,other={})=>
 engine.observe({mint:M,at:T+i*1000,fdvUsd:fdv,
  sourceSegment:1,sequence:i,sourceAccepted:true,feedHealthy:true,
  executionEvidence:ev(T+i*1000),
  risk:{riskStatus:'INCOMPLETE',riskFlags:[]},...other});

test('DR5 no same-tick fills and every model gets an independent paper account',()=>{
 const p=new DipPaperEngine();
 for(const model of models){
  const created=attempt(p,model);
  assert.equal(created[0].type,'dip_paper_candidate_created');
  assert.equal(typeof created[0].id,'number');
  assert.equal(created[0].candidateId,'G|'+model);
 }
 assert.equal(p.positions.size,0);
 assert.equal(tick(p,0).length,0,'model event trade cannot fill itself');
 const receipts=tick(p,1);
 assert.equal(receipts.length,3);
 assert.ok(receipts.every(x=>x.type==='dip_paper_entry_modeled'));
 assert.ok(receipts.every(x=>x.stakeUsd===50&&x.executionVerified===false));
 assert.deepEqual(receipts.map(x=>x.id),[4,5,6]);
 assert.equal(p.positions.size,3);
 for(const model of models){
  assert.equal(p.accounts[model].cashUsd,950);
  assert.equal(p.accounts[model].startingCashUsd,1000);
 }
 assert.equal(p.summary().realOrdersEnabled,false);
 assert.equal(p.summary().verifiedFills,0);
});
test('no canonical reserves => blocked, NOT a guessed paper fill',()=>{
 const p=new DipPaperEngine();
 attempt(p);
 const out=tick(p,1,16000,{executionEvidence:null});
 assert.equal(out.length,1);
 assert.equal(out[0].type,'dip_paper_entry_blocked');
 assert.ok(out[0].reason.includes('ENTRY_MODEL_UNVERIFIED_'));
 assert.equal(p.positions.size,0);
 assert.equal(p.accounts.FLOW_RECLAIM.cashUsd,1000);
 assert.equal(p.closed,0);
});
test('R10A blocked model entry records full quote context and reserve failures',()=>{
 const p=new DipPaperEngine();
 attempt(p);
 const missing={...ev(T+1000),quoteContextResolved:null,
  poolBaseReservesUi:0,canonicalPool:null,isCanonicalPool:false};
 const out=tick(p,1,16000,{executionEvidence:missing});
 assert.equal(out.length,1);
 assert.equal(out[0].type,'dip_paper_entry_blocked');
 assert.equal(out[0].modeledFill,false);
 assert.equal(out[0].verifiedFill,false);
 assert.equal(out[0].executableQuoteVerified,false);
 assert.equal(out[0].quoteContextStatus,'UNATTESTED_PROVIDER_FIELDS');
 assert.ok(out[0].quoteFailureReasons.includes('QUOTE_CONTEXT_UNRESOLVED'));
 assert.ok(out[0].quoteFailureReasons.includes('CANONICAL_POOL_NOT_VERIFIED'));
 assert.ok(out[0].quoteFailureReasons.includes('POOL_RESERVES_MISSING_OR_INVALID'));
 assert.equal(p.positions.size,0);
});
test('critical rug flags prevent modeled entry even if price structure looks good',()=>{
 const p=new DipPaperEngine();
 const out=attempt(p,'FLOW_RECLAIM',{
  riskAtObservation:{classification:'CRITICAL_FLAGS_OBSERVED'}
 });
 assert.equal(out[0].type,'dip_paper_entry_blocked');
 assert.equal(p.pending.size,0);
 assert.equal(p.modeledEntries,0);
 const q=new DipPaperEngine();
 attempt(q);
 const barred=tick(q,1,16000,{
  risk:{riskStatus:'HIGH_RISK',riskFlags:['MINT_AUTHORITY_ACTIVE']}
 });
 assert.equal(barred[0].reason,'CRITICAL_RUG_FLAGS_AT_ENTRY');
 assert.equal(q.positions.size,0);
});
test('25% price rise triggers partial model exit; subsequent trailing stop closes all units',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const partial=tick(p,2,21000);
 assert.equal(partial.length,1);
 assert.equal(partial[0].type,'dip_paper_partial_exit_modeled');
 assert.equal(p.positions.get('G|FLOW_RECLAIM').remainingFraction,.5);
 assert.equal(p.positions.get('G|FLOW_RECLAIM').firstTargetTaken,true);
 const closed=tick(p,3,17000);
 assert.equal(closed.length,1);
 assert.equal(closed[0].type,'dip_paper_position_closed_modeled');
 assert.equal(closed[0].reason,'TRAILING_STOP');
 const position=p.positions.get('G|FLOW_RECLAIM');
 assert.equal(position.exits.length,2);
 assert.equal(position.status,'CLOSED');
 assert.ok(Number.isFinite(position.modeledNetUsd));
 assert.ok(Number.isFinite(position.stressNetUsd));
 assert.ok(position.stressNetUsd<position.modeledNetUsd);
 assert.equal(p.accounts.FLOW_RECLAIM.closed,1);
 assert.equal(p.accounts.FLOW_RECLAIM.modeledClosedNetUsd,
  position.modeledNetUsd);
});
test('an observed stop without reserve evidence leaves unresolved P&L and locked stake',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const unverified=tick(p,2,13000,{executionEvidence:null});
 assert.equal(unverified[0].type,'dip_paper_exit_unverified');
 assert.equal(unverified[0].pnlUsd,null);
 assert.equal(p.positions.get('G|FLOW_RECLAIM').status,'OPEN');
 assert.equal(p.accounts.FLOW_RECLAIM.cashUsd,950);
 assert.equal(p.closed,0);
 const ended=p.interrupt(M,T+3000,'PROVIDER_COVERAGE_INTERRUPTED');
 assert.equal(ended[0].type,'dip_paper_position_unresolved');
 assert.equal(ended[0].pnlUsd,null);
 assert.equal(p.positions.get('G|FLOW_RECLAIM').status,'UNRESOLVED');
 assert.equal(p.accounts.FLOW_RECLAIM.cashUsd,950);
 assert.equal(p.summary().metrics.unresolved,1);
});
test('changed pool cannot be made into a synthetic exit at earlier reserves',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const out=tick(p,2,13000,{executionEvidence:ev(T+2000,'DIFFERENT_POOL')});
 assert.equal(out[0].type,'dip_paper_exit_unverified');
 assert.equal(out[0].evidenceReason,'POOL_CHANGED_BETWEEN_ENTRY_AND_EXIT');
 assert.equal(p.positions.get('G|FLOW_RECLAIM').modeledNetUsd,null);
});
test('on a high-risk deterioration, a later covered modeled exit is attempted promptly',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const result=tick(p,2,16200,{
  risk:{riskStatus:'HIGH_RISK',riskFlags:['FREEZE_AUTHORITY_ACTIVE']}
 });
 assert.equal(result[0].type,'dip_paper_position_closed_modeled');
 assert.equal(result[0].reason,'RUG_RISK_ESCALATION');
 assert.equal(result[0].realizedRealMoneyUsd,null);
});
test('stale or changed segment never marks a resolved sale',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const ended=tick(p,2,20500,{sourceSegment:2});
 assert.equal(ended[0].type,'dip_paper_position_unresolved');
 assert.equal(p.positions.get('G|FLOW_RECLAIM').status,'UNRESOLVED');
 assert.equal(p.positions.get('G|FLOW_RECLAIM').modeledNetUsd,null);
});
test('restart reconciles open positions as unresolved, never assumes a realized stop',()=>{
 const p=new DipPaperEngine();
 attempt(p);tick(p,1,16000);
 const saved=JSON.parse(JSON.stringify(p.serialize({savedAt:T+1500})));
 const q=DipPaperEngine.restore(saved);
 const events=q.markRestart(T+2000);
 assert.equal(events.length,1);
 assert.equal(events[0].type,'dip_paper_position_unresolved');
 assert.equal(q.positions.get('G|FLOW_RECLAIM').status,'UNRESOLVED');
 assert.equal(q.accounts.FLOW_RECLAIM.cashUsd,950);
 assert.throws(()=>DipPaperEngine.restore(saved,{stakeUsd:60}),/RULE_DRIFT/);
 assert.throws(()=>DipPaperEngine.restore({version:0}),/checkpoint/);
});
test('paper audit receipt IDs are strict numeric increasing values for DR8',()=>{
 const p=new DipPaperEngine();
 attempt(p);
 tick(p,1,16000);
 tick(p,2,14000);
 const e=p.events;
 assert.deepEqual(e.map(x=>x.id),[1,2,3]);
 assert.equal(e[1].stakeUsd,50);
 assert.equal(e[1].positionId,'G|FLOW_RECLAIM');
 assert.ok(!e.some(x=>x.realOrder===true));
});
