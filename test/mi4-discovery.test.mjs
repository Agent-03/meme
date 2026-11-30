import test from 'node:test';
import assert from 'node:assert/strict';
import {accountObservedTrades} from '../mi/wallet-accounting.mjs';
import {fingerprint} from '../mi/wallet-fingerprint.mjs';
import {researchSummary,clusterProfiles,signTail} from '../mi/wallet-discovery.mjs';
import {reconcileTransaction,compareObservedFlows} from '../mi/wallet-reconcile.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
const NOW=1800000000000, wallet='5'.repeat(44), other='6'.repeat(44), mint='7'.repeat(44), pair='8'.repeat(44), signature='3'.repeat(88);
const t=(i,side='buy',extra={})=>({wallet,mint,pair,signature:'3'.repeat(84)+String(i).padStart(4,'1'),slot:100+i,chainAt:NOW+i*1000,receivedAt:NOW+i*1000+10,eventKey:'e'+i,program:'pumpfun',segment:'s',side,baseRaw:'1000000',quoteRaw:'1000000000',quoteSymbol:'SOL',quoteDecimals:9,grossUsd:side==='buy'?10:12,...extra});
const analyze=(rows,w=wallet)=>{const a=accountObservedTrades(rows);return researchSummary(w,rows,fingerprint(rows,a),a)};
test('1 and 399 SOL events in one signature aggregate as one observed gross whale transaction, not independent purchases',()=>{
 const rows=[t(1,'buy',{signature,grossUsd:71.207799}),t(2,'buy',{signature,slot:101,quoteRaw:'399000000000',grossUsd:28411.911813})];
 const r=analyze(rows);assert.equal(r.whale.events,2);assert.ok(Math.abs(r.whale.usd-28483.119612)<1e-8);
 assert.equal(r.behavior.frequency.distinctTransactions,1);assert.equal(r.systematic,false);assert.equal(r.fast,false);
 assert.equal(r.qualification.status,'INSUFFICIENT_OR_FAILED_GATES');
});
test('fixed sizing requires distinct transactions, clusters do not claim ownership',()=>{
 const rows=Array.from({length:12},(_,i)=>t(i+1,'buy',{signature:'3'.repeat(87)+'123456789ABC'[i]}));
 const a=analyze(rows),b=analyze(rows,other);
 assert.equal(a.systematic,true);assert.equal(a.fast,true);
 const c=clusterProfiles([a,b]);assert.equal(c.length,1);assert.equal(c[0].minimumSimilarity,1);assert.equal(c[0].ownershipInferred,false);
 const same=analyze(rows.map(r=>({...r,signature})));assert.equal(same.systematic,false);assert.equal(same.fast,false);
});
test('gross research gates and exploratory sign tail do not claim an established edge',()=>{
 const rows=[];
 for(let i=0;i<30;i++){const m='m'+i;rows.push(t(i*2+1,'buy',{mint:m}),t(i*2+2,'sell',{mint:m}))}
 const a=analyze(rows),q=a.qualification;
 assert.equal(q.pricedMatchedSells,30);assert.equal(q.status,'DESCRIPTIVE_RESEARCH_ELIGIBLE');
 assert.equal(q.holdoutNewMints,14);assert.equal(q.holdoutMintWins,14);assert.ok(Math.abs(q.exploratorySignP-1/16384)<1e-10);
 assert.equal(q.netProfitVerified,false);assert.equal(q.statisticalEdgeVerified,false);
 assert.ok(Math.abs(signTail(3,1)-5/16)<1e-12);
});
const tx={slot:101,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet},{pubkey:pair}]}},meta:{err:null,fee:5000,preBalances:[2000000000,2039280],postBalances:[999995000,2039280],preTokenBalances:[{accountIndex:1,mint,owner:wallet,uiTokenAmount:{amount:'2',decimals:6}}],postTokenBalances:[{accountIndex:1,mint,owner:wallet,uiTokenAmount:{amount:'1000002',decimals:6}}]}};
test('confirmed native balance changes preserve raw values and never infer per-swap spend',()=>{
 const r=reconcileTransaction(tx,{wallet,signature,slot:101});
 assert.equal(r.walletNativeLamportDelta,'-1000005000');assert.equal(r.nativeDeltaExcludingNetworkFee,'-1000000000');assert.equal(r.networkFeeLamports,'5000');
 const flow=compareObservedFlows(r,[t(1,'buy',{signature})]);
 assert.equal(flow.flows.length,2);assert.ok(flow.flows.every(x=>x.status==='EXACT_NET_BALANCE_MATCH'));
 const mismatch=compareObservedFlows(r,[t(1,'buy',{signature,quoteRaw:'399000000000'})]);
 assert.equal(mismatch.flows.find(x=>x.decimals===9).status,'DIFFERS');
 assert.equal(r.tokenDeltas[0].delta,'1000000');assert.equal(r.tradeSpendVerified,false);assert.equal(r.netProfitVerified,false);
 assert.equal(reconcileTransaction(tx,{wallet,signature:'4'.repeat(88),slot:101}),null);
 assert.equal(reconcileTransaction(tx,{wallet,signature,slot:102}),null);
 const missing=reconcileTransaction({...tx,meta:{...tx.meta,preTokenBalances:[]}},{wallet,signature,slot:101});
 assert.equal(missing.tokenDeltas.length,0);assert.equal(missing.tokenEvidencePartial,true);
});
test('SQLite discovery, watch preferences and queued reconciliation',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now});const r=new WalletResearch({store,now:()=>now});
 try{
  store.setConnected(true);store.onReceipt=x=>r.onReceipt(x);
  assert.equal(r.watch(wallet,true).watching,true);
  assert.equal(store.observe(t(1,'buy',{signature,segment:store.segment,grossUsd:1200})),true);
  r.scan();let s=r.snapshot();assert.equal(s.scannedWallets,1);assert.equal(s.whales.length,1);assert.equal(s.watch.length,1);
  assert.equal(s.reconciliation.jobs[0].status,'PENDING');
  const collector={canNativeRpc:()=>true,stopped:false,nativeTransaction:async()=>tx};
  assert.equal(await r.tickRpc(collector),true);
  s=r.snapshot();assert.equal(s.reconciliation.jobs[0].status,'CONFIRMED');assert.equal(r.reconciliation(wallet).records.length,1);assert.equal(r.reconciliation(wallet).records[0].observedFlowComparison.flows.length,2);
  assert.equal(r.request(wallet,signature).alreadyReconciled,true);
  assert.equal(r.watch(wallet,false).watching,false);assert.equal(r.snapshot().watch.length,0);
 }finally{r.close();store.close()}
});

test('holdout excludes tokens with any observed activity before the split',()=>{
 const rows=[];
 for(let i=0;i<30;i++){const m='m'+i;rows.push(t(i*2+1,'buy',{mint:m}),t(i*2+2,'sell',{mint:m}))}
 // Additional earlier unmatched activity on a later mint. Keep all priced
 // matched outcomes unchanged by placing it in a separate capture segment.
 rows.push(t(0,'buy',{mint:'m29',segment:'earlier',slot:1}));
 const q=analyze(rows).qualification;
 assert.equal(q.pricedMatchedSells,30);
 assert.equal(q.holdoutNewMints,13);
 assert.equal(q.holdoutDefinition,'NO_OBSERVED_ACTIVITY_BEFORE_SPLIT_SLOT');
});
test('duplicate or truncated token evidence cannot produce exact flow matches',()=>{
 const duplicate={...tx,meta:{...tx.meta,preTokenBalances:[...tx.meta.preTokenBalances,...tx.meta.preTokenBalances]}};
 const r=reconcileTransaction(duplicate,{wallet,signature,slot:101});
 assert.equal(r.tokenEvidencePartial,true);assert.equal(r.tokenDeltas.length,0);
 const valid=reconcileTransaction(tx,{wallet,signature,slot:101});
 const limited=compareObservedFlows(valid,[t(1,'buy',{signature})],{receiptLimitExceeded:true});
 assert.equal(limited.receiptLimitExceeded,true);
 assert.ok(limited.flows.every(x=>x.status==='UNKNOWN'));
});
test('dirty wallet disappears from cached discovery until reindexed',()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now});const r=new WalletResearch({store,now:()=>now});
 try{
  store.setConnected(true);
  assert.equal(store.observe(t(1,'buy',{signature,segment:store.segment,grossUsd:1200})),true);
  r.scan();assert.equal(r.snapshot().whales.length,1);
  assert.equal(store.observe(t(2,'buy',{signature:'4'.repeat(88),segment:store.segment})),true);
  assert.equal(r.snapshot().scannedWallets,0);assert.equal(r.snapshot().indexedEver,1);assert.equal(r.snapshot().whales.length,0);
  now+=1000;r.scan();assert.equal(r.snapshot().whales.length,1);assert.equal(r.snapshot().whales[0].observations,2);
 }finally{r.close();store.close()}
});
test('partial native reconciliation is retried and never becomes confirmed solely because a record exists',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now});const r=new WalletResearch({store,now:()=>now});
 try{
  store.setConnected(true);store.onReceipt=x=>r.onReceipt(x);
  assert.equal(store.observe(t(1,'buy',{signature,segment:store.segment,grossUsd:1200})),true);
  const partial={...tx,meta:{...tx.meta,preTokenBalances:[]}};
  const collector={canNativeRpc:()=>true,stopped:false,nativeTransaction:async()=>partial};
  for(let i=1;i<=3;i++){
   assert.equal(await r.tickRpc(collector),true);
   assert.equal(r.snapshot().reconciliation.jobs[0].status,i===3?'PARTIAL':'PENDING');
   now+=30000*i;
  }
  assert.equal(r.reconciliation(wallet).records[0].tokenEvidencePartial,true);
  assert.equal(r.request(wallet,signature).queued,true);
  collector.nativeTransaction=async()=>tx;
  assert.equal(await r.tickRpc(collector),true);
  assert.equal(r.snapshot().reconciliation.jobs[0].status,'CONFIRMED');
 }finally{r.close();store.close()}
});
