import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
import {HISTORY_VERSION} from '../mi/wallet-history-accounting.mjs';
import {deriveLocalReplay} from '../mi/wallet-history-local-replay.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const wallet='5'.repeat(44),now=1800000000000;
const sig=i=>{const b=Buffer.alloc(64,7);b.writeUInt32LE(i);return base58Encode(b)};
const tx=i=>({slot:i,blockTime:now/1000,transaction:{signatures:[sig(i)],message:{accountKeys:[{pubkey:wallet,signer:true}],instructions:[]}},meta:{err:{InstructionError:[0,'Custom']},fee:5000}});
test('DISC.4R.1 real workers finish disjoint batches, isolate invalid raw, retain evidence and survive restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'disc4r1-')),file=join(dir,'wallet.sqlite');let store,research,h;
 try{
  store=new WalletStore({file,now:()=>now});research=new WalletResearch({store,now:()=>now});
  h=new WalletHistory({store,research,now:()=>now,autoLimit:0});h.track(wallet);
  h.atomic(()=>{for(let i=1;i<=41;i++){h.st.insertSig.run(wallet,sig(i),i,now/1000,null,now);h.st.putRaw.run(sig(i),i,i===17?'not json':JSON.stringify(tx(i)),now);h.st.evidence.run(wallet,sig(i),i,'MI4C-HISTORY-2',JSON.stringify({version:'MI4C-HISTORY-2'}))}});
  // Existing version already current, but the historical rows have not all
  // been queued. A new repair checkpoint must detect the missing jobs.
  store.db.prepare("DELETE FROM wallet_history_meta WHERE key=?").run('local-seed:'+HISTORY_VERSION+':DISC4R1');
  const cursor=sig(41);store.db.prepare('UPDATE wallet_history_targets SET back_cursor=? WHERE wallet=?').run(cursor,wallet);
  await h.close();h=new WalletHistory({store,research,autoLimit:0,workerFile:file,replayWorkers:2,replayBatch:16});
  while(!h.migrationSeedDone)h.seedMigrationStep();assert.equal(h.reprocessSnapshot().pending,41);assert.equal(h.reprocessLocal(),32);assert.equal(h.reprocessSnapshot().activeWorkers,2);
  const deadline=Date.now()+12000;while(h.reprocessSnapshot().pending&&Date.now()<deadline){await wait(20);h.reprocessLocal()}
  const r=h.reprocessSnapshot();assert.equal(r.pending,0);assert.equal(r.reprocessed,40);assert.equal(r.unresolved,1);assert.equal(r.errors,0);assert.equal(r.records,41);assert.equal(r.state,'QUEUE_DRAINED_WITH_UNRESOLVED');
  assert.equal(store.db.prepare('SELECT reason FROM wallet_history_reprocess_failures').get().reason,'RAW_JSON_INVALID');
  assert.equal(h.st.raw.get(sig(17)).record,'not json');assert.equal(h.st.target.get(wallet).back_cursor,cursor);
  assert.equal(h.snapshot().currentEvidenceRecords,40);await h.close();
  h=new WalletHistory({store,research,autoLimit:0,workerFile:file});assert.equal(h.reprocessLocal(),0);assert.equal(h.reprocessSnapshot().seedingComplete,true);
  const out=join(dir,'audit.json'),p=spawnSync(process.execPath,['scripts/audit-mi-local-replay.mjs','--db',file,'--out',out],{encoding:'utf8',timeout:15000});assert.equal(p.status,0,p.stderr);
  const a=JSON.parse(await readFile(out,'utf8'));assert.equal(a.coverage.eligibleLocal,41);assert.equal(a.coverage.currentLocal,40);assert.equal(a.coverage.unresolvedLocal,1);assert.equal(a.localMigrationVerified,false);
 }finally{await h?.close();await research?.close();store?.close();await rm(dir,{recursive:true,force:true})}
});
test('DISC.4R.1 stale raw results cannot overwrite new evidence or consume pending jobs',async()=>{
 const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now}),h=new WalletHistory({store,research,now:()=>now,autoLimit:0});
 try{
  h.track(wallet);h.st.insertSig.run(wallet,sig(1),1,now/1000,null,now);h.st.putRaw.run(sig(1),1,JSON.stringify(tx(1)),now);
  store.db.prepare("INSERT INTO wallet_history_reprocess VALUES(?,?,?,?,?,'PENDING')").run(wallet,sig(1),1,HISTORY_VERSION,100);
  const task=h.reprocessSt.ready.all(HISTORY_VERSION)[0],result=deriveLocalReplay(task,h.replayRaw.get(sig(1)),[]);
  h.st.putRaw.run(sig(1),1,JSON.stringify(tx(1)),now+1);
  assert.equal(h.commitReplay({tasks:[task],started:now},[result]),0);assert.equal(h.reprocessSnapshot().pending,1);assert.equal(h.reprocessSnapshot().staleInputs,1);
  assert.equal(h.reprocessLocal(),1);assert.equal(h.reprocessSnapshot().pending,0);
 }finally{await h.close();await research.close();store.close()}
});
test('DISC.4R.1 changed observed receipt identity makes a worker result stale',async()=>{
 const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now}),h=new WalletHistory({store,research,now:()=>now,autoLimit:0});
 try{
  h.track(wallet);h.st.insertSig.run(wallet,sig(1),1,now/1000,null,now);h.st.putRaw.run(sig(1),1,JSON.stringify(tx(1)),now);
  store.db.prepare("INSERT INTO wallet_history_reprocess VALUES(?,?,?,?,?,'PENDING')").run(wallet,sig(1),1,HISTORY_VERSION,100);
  const task=h.reprocessSt.ready.all(HISTORY_VERSION)[0],result=deriveLocalReplay(task,h.replayRaw.get(sig(1)),[]);
  store.st.insert.run('late',wallet,'6'.repeat(44),'fixture',1,now,now,'buy',null,JSON.stringify({eventKey:'late',signature:sig(1)}));
  assert.equal(h.commitReplay({tasks:[task],started:now},[result]),0);assert.equal(h.reprocessSnapshot().pending,1);
 }finally{await h.close();await research.close();store.close()}
});
