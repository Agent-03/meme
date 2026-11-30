import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {RuntimePerformance,SnapshotCache} from '../mi/runtime-performance.mjs';
import {compressJournalDay} from '../mi/journal-archive.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
import {HistoryScheduler} from '../mi/wallet-history-scheduler.mjs';
import {SCHEDULER_SQL} from '../mi/wallet-history-scheduler-queries.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const wallet='5'.repeat(44), now=1800000000000;
const signature=i=>{const b=Buffer.alloc(64,7);b.writeUInt32LE(i);return base58Encode(b)};
test('PERF snapshot cache is bounded, reports age, and keeps last successful snapshot on failure',()=>{
 let clock=0,calls=0;const c=new SnapshotCache({ttlMs:100,now:()=>clock});
 const read=()=>c.get(()=>({count:++calls}));
 assert.equal(read().count,1);clock=99;assert.equal(read().snapshotAgeMs,99);assert.equal(calls,1);
 clock=100;assert.equal(read().count,2);clock=201;const stale=c.get(()=>{throw Error('test')});
 assert.equal(stale.count,2);assert.equal(stale.snapshotError,'SNAPSHOT_REFRESH_FAILED');assert.equal(stale.snapshotAgeMs,101);
 c.invalidate();assert.equal(read().count,3);
});
test('PERF startup, task, storage and memory diagnostics report bounded measurements',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi-perf-diag-')),p=new RuntimePerformance({log:()=>{}});
 try{
  await writeFile(join(dir,'2020-01-01.ndjson'),'{}\n');
  await writeFile(join(dir,'wallet.sqlite'),'fixture');await writeFile(join(dir,'wallet.sqlite-wal'),'wal');
  p.mark('test');assert.equal(p.time('fixture',()=>7),7);
  await p.sampleStorage({walletFile:join(dir,'wallet.sqlite'),nativeFile:':memory:',journalFolder:dir});
  const d=p.snapshot();assert.equal(d.startup[0].stage,'test');assert.equal(d.tasks.fixture.count,1);
  assert.equal(d.storage.wallet.databaseBytes,7);assert.equal(d.storage.wallet.walBytes,3);assert.equal(d.storage.journalBytes,3);assert.ok(d.memory.rssBytes>0);assert.equal(d.tradingEnabled,false);
 }finally{p.close();await rm(dir,{recursive:true,force:true})}
});
test('PERF closed-day archive is byte-for-byte verified and never overwrites or deletes raw journal',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi-perf-gzip-')),day='2020-01-01',source=join(dir,day+'.ndjson');
 try{
  const input=Buffer.from('{"type":"receipt"}\n'.repeat(20000));await writeFile(source,input);
  const result=await compressJournalDay(dir,day,{now:Date.parse('2020-01-02T00:00:00Z')});
  assert.equal(result.sha256,createHash('sha256').update(input).digest('hex'));assert.equal(result.verified,true);
  assert.deepEqual(gunzipSync(await readFile(source+'.gz')),input);assert.deepEqual(await readFile(source),input);
  assert.ok((await stat(source+'.gz')).size<input.length);
  await assert.rejects(compressJournalDay(dir,day),/ARCHIVE_ALREADY_EXISTS/);
  await assert.rejects(compressJournalDay(dir,'2020-01-02',{now:Date.parse('2020-01-02T00:00:00Z')}),/ARCHIVE_REQUIRES_PAST_UTC_DAY/);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('PERF history startup repair is bounded, durable and does not reschedule existing recovered jobs',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi-perf-repair-'));let store,research,h;
 try{
  const file=join(dir,'wallet.sqlite');store=new WalletStore({file,now:()=>now});research=new WalletResearch({store,now:()=>now});
  h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet}});
  h.track(wallet);h.atomic(()=>{for(let i=1;i<=600;i++)h.st.insertSig.run(wallet,signature(i),i,null,null,now);h.st.insertJob.run(signature(1),1,100,now);h.st.finish.run('RECOVERED',1,now,signature(1))});
  h.fastRecovery.repairJobs();assert.equal(h.fastRecovery.repairCursor,256);assert.equal(h.fastRecovery.repairDone,false);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM wallet_history_jobs').get().n,256);
  await h.close();h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet}});
  assert.equal(h.fastRecovery.repairCursor,256);while(!h.fastRecovery.repairDone)h.fastRecovery.repairJobs();
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM wallet_history_jobs').get().n,600);
  assert.equal(store.db.prepare('SELECT status FROM wallet_history_jobs WHERE signature=?').get(signature(1)).status,'RECOVERED');
 }finally{await h?.close();await research?.close();store?.close();await rm(dir,{recursive:true,force:true})}
});
test('PERF historical evidence migration executes in a real worker and retains raw data',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi-perf-worker-'));let store,research,h;
 try{
  const file=join(dir,'wallet.sqlite');store=new WalletStore({file,now:()=>now});research=new WalletResearch({store,now:()=>now});
  h=new WalletHistory({store,research,now:()=>now,autoLimit:0});h.track(wallet);
  const sig=signature(1),tx={slot:1,blockTime:now/1000,transaction:{signatures:[sig],message:{accountKeys:[{pubkey:wallet,signer:true}],instructions:[]}},meta:{err:{InstructionError:[0,'Custom']},fee:5000}};
  h.st.insertSig.run(wallet,sig,1,tx.blockTime,null,now);h.st.putRaw.run(sig,1,JSON.stringify(tx),now);
  h.st.evidence.run(wallet,sig,1,'MI4C-HISTORY-2',JSON.stringify({version:'MI4C-HISTORY-2'}));
  store.db.prepare("UPDATE wallet_history_meta SET value='MI4C-HISTORY-2' WHERE key='evidence_version'").run();
  await h.close();h=new WalletHistory({store,research,now:()=>now,autoLimit:0,workerFile:file});
  h.seedMigrationStep();assert.equal(h.reprocessSnapshot().pending,1);assert.equal(h.reprocessLocal(),1);
  const deadline=Date.now()+8000;while(h.reprocessSnapshot().pending&&Date.now()<deadline){await wait(20);h.reprocessLocal()}
  const result=h.reprocessSnapshot();assert.equal(result.mode,'READ_ONLY_WORKER');assert.equal(result.pending,0);assert.equal(result.reprocessed,1);assert.equal(result.errors,0);
  assert.equal(h.st.raw.get(sig).record,JSON.stringify(tx));assert.equal(h.snapshot().currentEvidenceRecords,1);
 }finally{await h?.close();await research?.close();store?.close();await rm(dir,{recursive:true,force:true})}
});
test('PERF page tuning backs off database stalls without reducing configured RPC budget',async()=>{
 const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now});
 const h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{pageSize:100,maxPageSize:1000}});
 try{const r=h.fastRecovery,range={id:1};r.tunePage(range,{status:'OK',results:[{result:{data:Array(100).fill({})}}]},1000,500,true,100);
  assert.equal(r.tuneFor(1).limit,20);assert.equal(r.metrics.ingestBackpressure,1);assert.equal(r.maxPageSize,1000);assert.equal(r.fullSupported,true);
 }finally{await h.close();await research.close();store.close()}
});

test('PERF.9 scheduler selects on a read-only worker; stale candidate is rejected by current eligibility',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi-perf-scheduler-'));let store,research,h,scheduler;
 try{
  const file=join(dir,'wallet.sqlite');store=new WalletStore({file,now:()=>now});research=new WalletResearch({store,now:()=>now});
  h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet}});h.track(wallet);
  const sig=signature(1);h.st.insertSig.run(wallet,sig,1,null,null,now);h.st.insertJob.run(sig,1,1000,now);
  scheduler=new HistoryScheduler(file);
  const deadline=Date.now()+8000;
  assert.equal(scheduler.poll('jobs',[now,now,10]),null);
  let rows=null;while(rows===null&&Date.now()<deadline){await wait(20);rows=scheduler.poll('jobs',[now,now,10])}
  assert.ok(rows);assert.equal(rows.length,1);assert.equal(rows[0].signature,sig);
  assert.equal(h.fastRecovery.st.eligibleJob.get(sig,now,now,1).signature,sig);
  h.st.finish.run('RECOVERED',1,now,sig);
  assert.equal(h.fastRecovery.st.eligibleJob.get(sig,now,now,1),undefined);
  assert.equal(scheduler.snapshot().queries.jobs.errors,0);
  // A pending job covered by an active range must not compete with the range.
  h.st.finish.run('PENDING',0,now,sig);
  h.fastRecovery.st.rangeAdd.run(wallet,1,2,'OBSERVED');
  assert.equal(h.fastRecovery.st.eligibleJob.get(sig,now,now,1),undefined);
  assert.equal(h.fastRecovery.st.eligibleFallback.get(sig,now,1).signature,sig);
  assert.ok(SCHEDULER_SQL.jobs.includes('NOT EXISTS'));
 }finally{await scheduler?.close();await h?.close();await research?.close();store?.close();await rm(dir,{recursive:true,force:true})}
});
