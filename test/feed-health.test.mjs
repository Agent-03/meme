import test from 'node:test';
import assert from 'node:assert/strict';
import {assessTradeFeed,explicitProviderQuotaNotice,protectQuotaSubscriptions,chooseStaleRecoveryProbe}
 from '../feed-health.mjs';
const t=200000;
const base={now:t,connected:true,authed:true,confirmed:3,
 firstConfirmedAt:t-100000,lastTradeAt:t-300,launchesSinceTrade:4,lastLaunchAt:t-100};
test('recent observed trade beats launches and is HEALTHY',()=>{
 const s=assessTradeFeed(base);
 assert.equal(s.status,'HEALTHY');
 assert.equal(s.newEntriesPaused,false);
 assert.equal(s.source,'received_trades');
});
test('stale launches with confirmed subscriptions detect dead trade feed, not presumed quota',()=>{
 const s=assessTradeFeed({...base,lastTradeAt:t-61000,
  launchesSinceTrade:41,lastLaunchAt:t-100});
 assert.equal(s.status,'STALE');
 assert.equal(s.newEntriesPaused,true);
 assert.equal(s.providerQuotaConfirmed,false);
 assert.match(s.reason,/possible, not proven/);
});
test('low-volume quiet feed does not claim provider exhaustion',()=>{
 const s=assessTradeFeed({...base,lastTradeAt:t-70000,
  launchesSinceTrade:1});
 assert.equal(s.status,'QUIET');
 assert.equal(s.providerQuotaConfirmed,false);
});
test('startup grace prevents false alarm even with launch activity',()=>{
 const s=assessTradeFeed({...base,lastTradeAt:null,firstConfirmedAt:t-2000,
  launchesSinceTrade:9});
 assert.equal(s.status,'AWAITING_TRADES');
});
test('after startup grace launch stream without trades is marked stale',()=>{
 const s=assessTradeFeed({...base,lastTradeAt:null,firstConfirmedAt:t-61000,
  launchesSinceTrade:9});
 assert.equal(s.status,'STALE');
});
test('connected without confirmed subscription is not described as healthy',()=>{
 assert.equal(assessTradeFeed({...base,confirmed:0}).status,'AWAITING_COVERAGE');
 assert.equal(assessTradeFeed({...base,connected:false}).status,'DISCONNECTED');
 assert.equal(assessTradeFeed({...base,authed:false}).status,'DISCONNECTED');
});
test('local estimate alone is not provider-confirmed quota exhaustion',()=>{
 const s=assessTradeFeed({...base,localRemaining:0,enforceLocalQuota:false});
 assert.equal(s.status,'HEALTHY');
 assert.equal(s.quotaEstimateReached,true);
 assert.equal(s.providerQuotaConfirmed,false);
 const enforced=assessTradeFeed({...base,localRemaining:0,enforceLocalQuota:true});
 assert.equal(enforced.status,'QUOTA_LIMITED');
 assert.equal(enforced.source,'enforced_local_estimate');
 assert.equal(enforced.discoveryPaused,true);
});
test('provider explicit limit message triggers quota hold until observation recovery',()=>{
 assert.equal(explicitProviderQuotaNotice({type:'error',message:'Monthly message quota exhausted'}),true);
 assert.equal(explicitProviderQuotaNotice({type:'notice',code:'USAGE_LIMIT_EXCEEDED'}),true);
 assert.equal(explicitProviderQuotaNotice({type:'notice',message:'Websocket disconnected'}),false);
 assert.equal(explicitProviderQuotaNotice({type:'error',message:'Rate limited for 1 second'}),false);
 assert.equal(explicitProviderQuotaNotice({type:'notice',message:'Quota limit approaching: 10% left'}),false);
 const s=assessTradeFeed({...base,providerQuotaNotice:true});
 assert.equal(s.status,'QUOTA_LIMITED');
 assert.equal(s.providerQuotaConfirmed,true);
 assert.equal(s.source,'provider_notice');
 assert.equal(s.discoveryPaused,true);
});
test('quota mode keeps active paper positions and pending exits; stops discovery',()=>{
 const tokens=[
  {mint:'fresh',stage:'SAMPLING'},
  {mint:'paper',paperStatus:'OPEN'},
  {mint:'alert',firstAlertStatus:'OPEN'},
  {mint:'pending',paperStatus:'PENDING_ENTRY'},
  {mint:'old-pin',stage:'ENTRY_WATCH'},
  {mint:'new-important',firstAlertStatus:'PENDING_ENTRY'}
 ];
 const selected=protectQuotaSubscriptions(tokens,new Set(['fresh','paper','alert','old-pin','pending']),5);
 assert.deepEqual(selected,['paper','alert','pending','new-important']);
 const limit=protectQuotaSubscriptions(tokens,new Set(['paper','alert']),2);
 assert.deepEqual(limit,['paper','alert']);
});
test('paper coverage must not be declared healthy in a demo-unauthed scenario',()=>{
 const s=assessTradeFeed({now:t,demo:true,connected:false,authed:false});
 assert.equal(s.status,'HEALTHY');
 assert.equal(s.source,'demo');
});

test('stale-feed canary replaces an idle monitor but preserves open paper subscriptions',()=>{
 const tokens=[
  {mint:'open',paperStatus:'OPEN',entryPinnedAt:100,launched:500},
  {mint:'idle',stage:'MONITORING',entryPinnedAt:null,launched:t-100000},
  {mint:'pin',stage:'ENTRY_WATCH',entryPinnedAt:200,launched:t-100000},
  {mint:'new',stage:'QUEUED',entryPinnedAt:null,launched:t-2000}
 ];
 const first=chooseStaleRecoveryProbe(tokens,
  new Set(['open','idle','pin']),['new'],{now:t,lastProbeAt:null,slots:3,intervalMs:60000});
 assert.equal(first.probeMint,'new');
 assert.deepEqual(first.mints,['open','pin','new']);
 const throttled=chooseStaleRecoveryProbe(tokens,
  new Set(first.mints),['idle'],{now:t+500,lastProbeAt:t,slots:3,intervalMs:60000});
 assert.equal(throttled.probeMint,null);
 assert.deepEqual(throttled.mints,first.mints);
});
test('stale recovery probes can rotate an idle pin, but never all-critical positions',()=>{
 const tokens=[
  {mint:'open',paperStatus:'OPEN',entryPinnedAt:100,launched:500},
  {mint:'idle-pin',entryPinnedAt:150,stage:'ENTRY_WATCH',launched:600},
  {mint:'fresh',entryPinnedAt:null,stage:'QUEUED',launched:t-100}
 ];
 const probe=chooseStaleRecoveryProbe(tokens,
  ['open','idle-pin'],['fresh'],{now:t,slots:2});
 assert.deepEqual(probe.mints,['open','fresh']);
 assert.equal(probe.probeMint,'fresh');
 const critical=[{mint:'open',paperStatus:'OPEN',entryPinnedAt:100},
  {mint:'pending',firstAlertStatus:'PENDING_ENTRY',entryPinnedAt:110},
  {mint:'fresh',stage:'QUEUED',entryPinnedAt:null,launched:t-100}];
 const noEviction=chooseStaleRecoveryProbe(critical,
  ['open','pending'],['fresh'],{now:t,slots:2});
 assert.deepEqual(noEviction.mints,['open','pending']);
 assert.equal(noEviction.probeMint,null);
});
