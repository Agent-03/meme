import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {NativeStore} from '../mi/native-store.mjs';
import {NativeIdentityRecovery} from '../mi/native-identity.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const pk=n=>{const b=Buffer.alloc(32,7);b.writeUInt32LE(n,0);return base58Encode(b)};
test('native SQLite mappings survive restart but prior-session observations cannot appear live',()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi3r8-store-'));const file=join(dir,'native.sqlite');let store;
 try{
  let now=1800000000000;
  store=new NativeStore({file,now:()=>now,maxPending:100});
  const mint=pk(1),pool=pk(2),identity={mint,verifiedOnchain:true,nativeIdentity:{curve:pk(3),supplyRaw:'1000000000000000'}};
  store.putIdentity(identity);store.putPool({pool,mint,quoteMint:pk(4),accountReadSlot:100});
  store.reject('pool:'+pk(5),'NOT_VERIFIED_CANONICAL_POOL',10000);
  const event={program:'pumpswap',name:'BuyEvent',fields:{pool}};
  const ctx={key:'event-1',at:now,slot:100};
  assert.equal(store.append('pool:'+pool,event,ctx),true);
  assert.equal(store.append('pool:'+pool,event,ctx),false);
  assert.equal(store.take('pool:'+pool,now).length,1);
  store.close();store=null;
  store=new NativeStore({file,now:()=>now,maxPending:100});
  assert.deepEqual(store.identity(mint),identity);assert.equal(store.pool(pool).mint,mint);
  assert.equal(store.poolsFor(mint).length,1);assert.ok(store.negative('pool:'+pk(5)));
  assert.equal(store.take('pool:'+pool,now).length,0);
  assert.equal(store.status().pendingRows,1);
  now+=10001;assert.equal(store.negative('pool:'+pk(5)),null);
 }finally{store?.close();rmSync(dir,{recursive:true,force:true})}
});
test('disk spool preserves >256 events for hot pool and isolates disconnected sessions',()=>{
 let now=1800000000000;const store=new NativeStore({file:':memory:',now:()=>now,maxPending:1000});
 try{
  for(let i=0;i<600;i++)assert.equal(store.append('pool:a',{fields:{n:i}},{key:'e'+i,at:now,slot:100+i}),true);
  assert.equal(store.take('pool:a',now).length,600);
  assert.equal(store.status().pendingDropped,0);
  store.rotate();assert.equal(store.take('pool:a',now).length,0);
  assert.equal(store.status().pendingRows,600);
 }finally{store.close()}
});
test('full spool drops current-window receipts explicitly and trims expired rows',()=>{
 let now=1800000000000;const store=new NativeStore({file:':memory:',now:()=>now,maxPending:10});
 try{
  for(let i=0;i<10;i++)assert.ok(store.append('pool:a',{}, {key:'e'+i,at:now,slot:i}));
  assert.equal(store.append('pool:a',{}, {key:'overflow',at:now,slot:11}),false);
  assert.equal(store.status().pendingDropped,1);
  now+=301000;
  assert.equal(store.append('pool:a',{}, {key:'new',at:now,slot:12}),true);
  assert.equal(store.status().pendingTrimmed,1);
 }finally{store.close()}
});
test('scheduler packs up to 100 raw account addresses without changing RPC rate limiter',async()=>{
 let now=1800000000000,calls=0,addresses=[];
 const collector={connected:true,stopped:false,canNativeRpc:()=>true,
  async nativeAccounts(a){calls++;addresses=a;return null}};
 const recovery=new NativeIdentityRecovery({market:{},collector,journal:{append(){}},now:()=>now});
 for(let i=0;i<150;i++)recovery.enqueue('pool',pk(i+1));
 for(let i=0;i<25;i++)recovery.enqueue('mint',pk(i+1000));
 await recovery.tick();
 assert.equal(calls,1);assert.equal(addresses.length,100);
 assert.equal(recovery.status().maxBatch,100);
 assert.equal(recovery.status().accountsRequested,100);
 await recovery.tick();assert.equal(calls,1);
});
test('negative canonical-pool cache blocks repeated recovery RPC work',()=>{
 const store=new NativeStore({file:':memory:'});
 try{
  const pool=pk(10);store.reject('pool:'+pool,'NOT_VERIFIED_CANONICAL_POOL');
  const recovery=new NativeIdentityRecovery({market:{},collector:{},journal:{append(){}},store});
  for(let i=0;i<50;i++)recovery.enqueue('pool',pool);
  assert.equal(recovery.pending.size,0);assert.equal(recovery.status().negativeHits,50);
 }finally{store.close()}
});
