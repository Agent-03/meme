import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeToken,chooseSubscriptions,chooseSubscriptionPlan,DEFAULT_RULES} from '../decision.mjs';

const now=100_000;
const token=(props={})=>({
 mint:'TOKEN_1',creator:'DEVELOPER_WALLET',launched:now-12_000,
 startedTrackingAt:now-12_000,stage:'SAMPLING',tracking:true,
 peakCapSol:65,capSol:64,creatorInitialBuySol:1,trades:[],...props
});
const trade=(at,side,wallet,sol,capSol=64)=>({at,side,wallet,sol,capSol});
test('creator selling is a risk flag, not an automatic rejection',()=>{
 const t=token({trades:[
  trade(now-6000,'sell','DEVELOPER_WALLET',.21),
  trade(now-3500,'buy','A',.18),trade(now-2800,'buy','B',.20),
  trade(now-1800,'buy','C',.14),trade(now-1300,'buy','D',.20),
  trade(now-500,'buy','E',.25)
 ]});
 const r=analyzeToken(t,now,150);
 assert.equal(r.creator.sells,1);
 assert.equal(r.creator.absorbed,true);
 assert.equal(r.stage,'ENTRY_WATCH');
 assert.equal(r.qualified,true);
 assert.ok(r.warnings.some(w=>w.includes('Creator wallet sold')));
});
test('creator sells without absorption: do not promote, do not auto-reject',()=>{
 const r=analyzeToken(token({trades:[trade(now-1500,'sell','DEVELOPER_WALLET',.8)]}),now,150);
 assert.equal(r.stage,'SAMPLING');
 assert.equal(r.qualified,false);
 assert.equal(r.creator.sells,1);
});
test('entry watch requires confirmed USD valuation, not a raw SOL value',()=>{
 const t=token({trades:[
  trade(now-3000,'buy','A',.15),trade(now-2200,'buy','B',.17),
  trade(now-1600,'buy','C',.2),trade(now-700,'buy','D',.1)
 ]});
 assert.equal(analyzeToken(t,now,null).qualified,false);
 assert.equal(analyzeToken(t,now,150).stage,'ENTRY_WATCH');
 assert.equal(analyzeToken({...t,capSol:300,peakCapSol:300},now,150).qualified,false);
});
test('weak/no trade activity expires after sampling instead of claiming a rug',()=>{
 const r=analyzeToken(token({startedTrackingAt:now-35_000,launched:now-35_000}),now,150);
 assert.equal(r.stage,'EXPIRED');
 assert.ok(!/rug/i.test(r.reason));
});
test('observed >40% collapse with heavy sales drops subscription',()=>{
 const r=analyzeToken(token({
  peakCapSol:95,capSol:52,trades:[
   trade(now-2500,'sell','A',.30,69),
   trade(now-1500,'sell','B',.25,60),
   trade(now-300,'sell','C',.27,52)
  ]}),now,150);
 assert.equal(r.stage,'REJECTED');
 assert.ok(r.reason.includes('suspected'));
});
test('early buyer cohort is not labelled linked to creator',()=>{
 const t=token({trades:[
  trade(now-11_000,'buy','A',.3),trade(now-10_500,'buy','B',.2),
  trade(now-10_300,'buy','C',.2),trade(now-10_100,'buy','D',.2)
 ]});
 const r=analyzeToken(t,now,150);
 assert.equal(r.early.wallets,4);
 assert.equal(r.early.linkedOwnerConfirmed,false);
 assert.ok(r.warnings.some(x=>x.includes('unverified')));
});
test('rejected tokens do not consume subscription slots',()=>{
 const selected=chooseSubscriptions([
  token({mint:'PROMISING',stage:'MONITORING'}),
  token({mint:'REJECTED',stage:'REJECTED'}),
  token({mint:'NEW',stage:'QUEUED',tracking:false,startedTrackingAt:null})
 ],2,150,DEFAULT_RULES,now);
 assert.equal(selected.length,2);
 assert.ok(selected.includes('PROMISING'));assert.ok(selected.includes('NEW'));
 assert.ok(!selected.includes('REJECTED'));
});


test('pinned entry retains long-term stage despite weak flow or severe risk and stays first in subscriptions',()=>{
 const pinned=token({
  mint:'PINNED',entryPinnedAt:now-90000,entryDismissed:false,
  stage:'ENTRY_WATCH',tracking:false,capSol:28,peakCapSol:100,
  startedTrackingAt:now-90000,trades:[
   trade(now-2400,'sell','A',.4,45),
   trade(now-1500,'sell','B',.4,33),
   trade(now-500,'sell','C',.5,28)
  ]
 });
 const result=analyzeToken(pinned,now,150);
 assert.equal(result.stage,'ENTRY_WATCH');
 assert.equal(result.qualified,false);
 assert.match(result.reason,/RISK ALERT/);
 const selection=chooseSubscriptions([
  pinned,token({mint:'OTHER',stage:'MONITORING',tracking:true})
 ],1,150,DEFAULT_RULES,now);
 assert.deepEqual(selection,['PINNED']);
});
test('manual dismissal permanently removes a pinned entry from subscription scheduling',()=>{
 const dismissed=token({
  mint:'DISMISSED',entryPinnedAt:now-1000,entryDismissed:true,
  stage:'EXPIRED',tracking:false
 });
 assert.deepEqual(chooseSubscriptions([
  dismissed,token({mint:'OTHER',stage:'QUEUED',tracking:false})
 ],1,150,DEFAULT_RULES,now),['OTHER']);
});

test('open first-alert position takes protected subscription slot ahead of idle Entry pins',()=>{
 const open=token({mint:'ALERT_OPEN',entryPinnedAt:now-1000,entryDismissed:false,
  stage:'ENTRY_WATCH',firstAlertStatus:'OPEN',paperStatus:null,tracking:true});
 const idle=token({mint:'PINNED_IDLE',entryPinnedAt:now-2000,entryDismissed:false,
  stage:'ENTRY_WATCH',firstAlertStatus:null,tracking:false});
 const fresh=token({mint:'NEW_LAUNCH',stage:'QUEUED',tracking:false,
  entryPinnedAt:null,startedTrackingAt:null,launched:now-1000});
 const plan=chooseSubscriptionPlan([idle,open,fresh],2,150,DEFAULT_RULES,now,1);
 assert.ok(plan.mints.includes('ALERT_OPEN'));
 assert.equal(plan.mints.length,2);
 assert.equal(plan.mints.filter(m=>m==='ALERT_OPEN').length,1);
});
