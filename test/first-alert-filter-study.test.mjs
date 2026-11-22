import test from 'node:test';
import assert from 'node:assert/strict';
import {FirstAlertFilterStudy,FIRST_ALERT_STUDY_VARIANTS,studyEvidence,
 normalizeStudyName} from '../first-alert-filter-study.mjs';
import {DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';
const T=1000000,BASE={...DEFAULT_FIRST_ALERT_RULES,
 stakeUsd:50,enabled:true,sniperEnabled:false,maxEntryWaitMs:10000};
const opts={enabled:true,startingCashUsd:1000,stakeUsd:50,maxChasePct:.05};
const study=(start=T)=>new FirstAlertFilterStudy(opts,start);
const tick=(mint,seq,fdvUsd,now=T+seq*200,side='buy',extra={})=>({
 mint,seq,now,fdvUsd,tradeSide:side,isNewTrade:true,quoteAt:now-10,
 tracking:true,coverageConfirmed:true,entryDismissed:false,
 executionEvidence:null,...extra
});
function signal(s,mint,at,fdvUsd=6000,name='Dream Cat',creator='CreatorX'){
 return s.step({x:tick(mint,1,fdvUsd,at),newAlert:true,
  firstSignal:{at,capUsd:fdvUsd,setupType:'EARLY_ACCUMULATION'},
  name,creator,baseRules:BASE,maxModeledPoolImpactPct:10});
}
function follow(s,mint,seq,fdv,at,side='buy',extra={}){
 return s.step({x:tick(mint,seq,fdv,at,side,extra),baseRules:BASE,
  maxModeledPoolImpactPct:10});
}
function closeOriginal(s,mint,at,pnl,{name='Dream Cat',creator='CreatorX'}={}){
 return s.observeOriginalClose({
  mint,status:'CLOSED',closedAt:at,realizedProxyPnlUsd:pnl,
  sniperMode:null
 },{name,creator});
}
test('normalize names with unicode and whitespace but never invent unknown',()=>{
 assert.equal(normalizeStudyName('  Dream   CAT '),'dream cat');
 assert.equal(normalizeStudyName('Ｄｒｅａｍ　Ｃａｔ'),'dream cat');
 assert.equal(normalizeStudyName('Unnamed'),null);
 assert.equal(normalizeStudyName('XY'),null);
});
test('signal-time evidence cannot see same-time or future original closes',()=>{
 const s=study();
 closeOriginal(s,'past-win',T+200,13);
 closeOriginal(s,'future-win',T+600,20);
 const evidence=studyEvidence(s.originalClosed,{
  mint:'NEW',name:' dream CAT ',creator:'CreatorX',signalAt:T+600
 });
 assert.equal(evidence.priorNameClosed,1);
 assert.equal(evidence.priorNameWins,1);
 assert.equal(evidence.priorCreatorClosed,1);
 assert.equal(evidence.evidenceCutoffAt,T+600);
 assert.equal(evidence.knownAtSignal,true);
});
test('empty history filters name and combined, not chase-only, and no signal-tick paper fill',()=>{
 const s=study();
 const res=signal(s,'ALPHA',T+400);
 assert.ok(res.changed);
 assert.equal(s.positions.NAME_HISTORY.get('ALPHA').status,'FILTERED');
 assert.equal(s.positions.COMBINED.get('ALPHA').status,'FILTERED');
 assert.equal(s.positions.CHASE_ONLY.get('ALPHA').status,'PENDING_ENTRY');
 assert.equal(s.positions.CHASE_ONLY.get('ALPHA').entryFdvUsd,null);
 assert.equal(s.positions.CHASE_ONLY.get('ALPHA').evidenceAtSignal.priorNameWins,0);
 assert.ok(res.events.every(e=>e.type==='first_alert_study_trade'));
 assert.equal(s.originalClosed.size,0);
});
test('chase-only rejects first later trade >5% and never buys at later dip',()=>{
 const s=study();
 signal(s,'BETA',T+200);
 follow(s,'BETA',2,6310,T+450);
 const p=s.positions.CHASE_ONLY.get('BETA');
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.reason,'CHASE_ABOVE_5_PERCENT');
 assert.equal(p.entryFdvUsd,null);
 assert.ok(p.observedChasePct>.05);
 follow(s,'BETA',3,6000,T+600);
 assert.equal(s.positions.CHASE_ONLY.get('BETA').status,'CANCELLED');
});
test('boundary 5% chase allowed; 5.01% rejected; new entries cost independent $50',()=>{
 const s=study();
 signal(s,'ALLOW',T+200,6000);
 signal(s,'REJECT',T+300,6000);
 follow(s,'ALLOW',2,6300,T+450);
 follow(s,'REJECT',2,6301,T+480);
 const opened=s.positions.CHASE_ONLY.get('ALLOW');
 assert.equal(opened.status,'OPEN');
 assert.equal(opened.entryFdvUsd,6300);
 assert.equal(opened.stakeUsd,50);
 assert.equal(s.positions.CHASE_ONLY.get('REJECT').status,'CANCELLED');
 const summary=s.summary(new Map());
 assert.equal(summary.variants.CHASE_ONLY.account.cashUsd,950);
 assert.equal(summary.variants.NAME_HISTORY.account.cashUsd,1000);
});
test('name-history entry passes only when earlier same-name win was already closed',()=>{
 const s=study();
 closeOriginal(s,'BEFORE',T+100,18,{name:'Rocket Frog',creator:'DifferentCreator'});
 const outcome=signal(s,'NOW',T+400,6000,'rocket frog','CreatorX');
 assert.ok(outcome.changed);
 assert.equal(s.positions.NAME_HISTORY.get('NOW').status,'PENDING_ENTRY');
 assert.equal(s.positions.COMBINED.get('NOW').status,'PENDING_ENTRY');
 assert.equal(s.positions.NAME_HISTORY.get('NOW').evidenceAtSignal.priorNameWins,1);
 assert.equal(s.positions.NAME_HISTORY.get('NOW').evidenceAtSignal.priorCreatorClosed,0);
 follow(s,'NOW',2,6250,T+550);
 assert.equal(s.positions.NAME_HISTORY.get('NOW').status,'OPEN');
 assert.equal(s.positions.COMBINED.get('NOW').status,'OPEN');
});
test('creator risk veto only after two distinct closed losing original trades',()=>{
 const s=study();
 closeOriginal(s,'WIN',T+100,20,{name:'Wave',creator:'DifferentCreator'});
 closeOriginal(s,'C1',T+150,-4,{name:'Other',creator:'BadCreator'});
 closeOriginal(s,'C2',T+200,-5,{name:'Separate',creator:'BadCreator'});
 signal(s,'NEW',T+400,6000,'Wave','BadCreator');
 assert.equal(s.positions.NAME_HISTORY.get('NEW').status,'PENDING_ENTRY');
 const combined=s.positions.COMBINED.get('NEW');
 assert.equal(combined.status,'FILTERED');
 assert.deepEqual(combined.filterReasons,['CREATOR_PREVIOUS_LOSSES']);
 assert.equal(combined.evidenceAtSignal.priorCreatorClosed,2);
 assert.equal(combined.evidenceAtSignal.priorCreatorWins,0);
 assert.equal(s.positions.CHASE_ONLY.get('NEW').status,'PENDING_ENTRY');
});
test('same creator past wins prevent the experimental all-loss creator veto',()=>{
 const s=study();
 closeOriginal(s,'WIN',T+100,30,{name:'Wave',creator:'BadCreator'});
 closeOriginal(s,'LOST1',T+140,-6,{name:'Red',creator:'BadCreator'});
 closeOriginal(s,'LOST2',T+180,-7,{name:'Green',creator:'BadCreator'});
 signal(s,'NEW',T+400,6000,'Wave','BadCreator');
 assert.equal(s.positions.COMBINED.get('NEW').status,'PENDING_ENTRY');
});
test('first observed sell opens pending exit, distinct later tick closes as modeled',()=>{
 const s=study();
 closeOriginal(s,'PRIOR',T+100,30,{name:'Moon Cat',creator:'Old'});
 signal(s,'NEW',T+400,6000,'Moon Cat','New');
 follow(s,'NEW',2,6100,T+600);
 follow(s,'NEW',3,6200,T+800,'sell');
 assert.equal(s.positions.COMBINED.get('NEW').status,'OPEN');
 assert.equal(s.positions.COMBINED.get('NEW').pendingExit.reason,'FIRST_OBSERVED_SELL');
 follow(s,'NEW',4,6200,T+1000);
 assert.equal(s.positions.COMBINED.get('NEW').status,'CLOSED');
 const out=s.positions.COMBINED.get('NEW');
 assert.equal(out.exits.length,1);
 assert.equal(out.exits[0].observedSequence,4);
 assert.ok(Number.isFinite(out.realizedProxyPnlUsd));
 assert.ok(out.exits[0].execution);
});
test('filtered variant preserves original comparison results without lookahead',()=>{
 const s=study();
 closeOriginal(s,'BEFORE',T+100,12,{name:'Alpha',creator:'A'});
 signal(s,'WIN',T+400,6000,'Alpha','X');
 signal(s,'LOSS',T+450,6000,'Beta','Y');
 follow(s,'WIN',2,7000,T+550); // chase rejects, name-only accepts
 const base=new Map([
  ['WIN',{mint:'WIN',status:'CLOSED',closedAt:T+1000,
   realizedProxyPnlUsd:22}],
  ['LOSS',{mint:'LOSS',status:'CLOSED',closedAt:T+1100,
   realizedProxyPnlUsd:-8}]
 ]);
 const result=s.summary(base);
 assert.equal(result.baseline.signals,2);
 assert.equal(result.baseline.closed,2);
 assert.equal(result.variants.COMBINED.missedBaselineWinners,1);
 assert.equal(result.variants.COMBINED.avoidedBaselineLosers,1);
 assert.equal(result.variants.COMBINED.missedBaselineWinnersPnlUsd,22);
 assert.equal(result.variants.COMBINED.avoidedBaselineLosersPnlUsd,-8);
 assert.equal(result.variants.COMBINED.realizedProxyPnlUsd,0);
});
test('paper study survives checkpoint and uses stored signal evidence after restart',()=>{
 const s=study();
 closeOriginal(s,'OLD',T+100,12,{name:'Rocket',creator:'A'});
 signal(s,'NEW',T+400,6000,'Rocket','B');
 const encoded=JSON.parse(JSON.stringify(s.serialize()));
 const restored=FirstAlertFilterStudy.restore(encoded,opts);
 assert.equal(restored.startedAt,s.startedAt);
 assert.equal(restored.positions.COMBINED.get('NEW').evidenceAtSignal.priorNameWins,1);
 assert.equal(restored.originalClosed.size,1);
 follow(restored,'NEW',2,6200,T+600);
 assert.equal(restored.positions.COMBINED.get('NEW').status,'OPEN');
 assert.equal(restored.positions.COMBINED.get('NEW').entryFdvUsd,6200);
 assert.throws(()=>FirstAlertFilterStudy.restore({version:1,startedAt:10,variants:{}},opts));
});
test('old closed outcomes cannot be silently imported as a new experimental advantage',()=>{
 const s=study(T+1000);
 assert.equal(closeOriginal(s,'HISTORICAL',T+200,100),false);
 assert.equal(s.originalClosed.size,0);
 assert.equal(closeOriginal(s,'NEW',T+1100,5),true);
 assert.equal(closeOriginal(s,'NEW',T+1100,5),false);
 assert.equal(s.originalClosed.size,1);
});
test('study never admits future name winners as signal-time prior history',()=>{
 const s=study();
 signal(s,'EARLY',T+400,6000,'Zelda','X');
 closeOriginal(s,'LATE_WIN',T+1000,100,{name:'Zelda',creator:'X'});
 assert.equal(s.positions.NAME_HISTORY.get('EARLY').status,'FILTERED');
 assert.equal(s.positions.COMBINED.get('EARLY').evidenceAtSignal.priorNameWins,0);
 signal(s,'LATER',T+1300,6000,'Zelda','X');
 assert.equal(s.positions.NAME_HISTORY.get('LATER').status,'PENDING_ENTRY');
});
test('study can be disabled without changing any original First Alert state',()=>{
 const s=new FirstAlertFilterStudy({...opts,enabled:false},T);
 const baseline=new Map([['A',{mint:'A',status:'PENDING_ENTRY'}]]);
 const result=signal(s,'A',T+200);
 assert.equal(result.changed,false);
 assert.equal(result.events.length,0);
 assert.equal(s.positions.CHASE_ONLY.size,0);
 assert.equal(baseline.get('A').status,'PENDING_ENTRY');
});
test('variant declarations remain separate and stable for audit',()=>{
 assert.deepEqual(FIRST_ALERT_STUDY_VARIANTS,[
  'NAME_HISTORY','CHASE_ONLY','COMBINED'
 ]);
});
