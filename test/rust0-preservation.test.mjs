import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createSnapshot,verifySnapshot,REQUIRED} from '../scripts/rust0-preservation.mjs';
import {canonical,benchmark} from '../scripts/rust0-baseline.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
test('RUST.0 snapshot copies all retained files including WAL, validates hashes and refuses overwrite',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rust0-copy-')),source=join(root,'data'),dest=join(root,'snapshot');
 try{
  for(const p of [...REQUIRED,'mi4/wallets.sqlite-wal','mi1/journal/2026-11-29.ndjson.gz','extra/checkpoint']){const path=join(source,p);await mkdir(dirname(path),{recursive:true});await writeFile(path,p)}
  const m=await createSnapshot(source,dest);assert.equal(m.files.length,7);assert.deepEqual(await verifySnapshot(dest),m);
  assert.equal(await readFile(join(source,'mi4/wallets.sqlite-wal'),'utf8'),'mi4/wallets.sqlite-wal');
  await assert.rejects(createSnapshot(source,dest));await assert.rejects(createSnapshot(source,join(source,'nested')),/MUST_BE_SEPARATE/);
  await writeFile(join(dest,'data','extra/checkpoint'),'tampered');await assert.rejects(verifySnapshot(dest),/BACKUP_HASH_MISMATCH/);
 }finally{await rm(root,{recursive:true,force:true})}
});
test('RUST.0 deterministic canonical serialization and read-only reference replay digest',async()=>{
 assert.equal(canonical({z:2,a:[{b:1,a:2},null]}),'{"a":[{"a":2,"b":1},null],"z":2}');
 const store=new WalletStore({file:':memory:'}),research=new WalletResearch({store}),h=new WalletHistory({store,research,autoLimit:0});
 try{
  const wallet='5'.repeat(44),signature=base58Encode(Buffer.alloc(64,7)),slot=1,now=1800000000000;
  const tx={slot,blockTime:now/1000,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true}],instructions:[]}},meta:{err:{InstructionError:[0,'Custom']},fee:5000}};
  h.track(wallet);h.st.insertSig.run(wallet,signature,slot,now/1000,null,now);h.st.putRaw.run(signature,slot,JSON.stringify(tx),now);
  const a=benchmark(store.db,10),b=benchmark(store.db,10);
  assert.equal(a.processed,1);assert.equal(a.inputSha256,b.inputSha256);assert.equal(a.outputSha256,b.outputSha256);assert.equal(a.statuses.FAILED_TRANSACTION,1);assert.equal(h.st.totals.get().evidenceRecords,0);assert.equal(h.st.raw.get(signature).record,JSON.stringify(tx));
 }finally{await h.close();await research.close();store.close()}
});
