import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {createFingerprintAccumulator,fingerprint} from '../mi/wallet-fingerprint.mjs';
import {accountObservedTrades} from '../mi/wallet-accounting.mjs';
import {forwardEvidence} from '../mi/wallet-forward-evidence.mjs';
const NOW=1800000000000, wallet='5'.repeat(44), other='6'.repeat(44),mint='7'.repeat(44),pair='8'.repeat(44);
const row=(i,extra={})=>({wallet,mint,pair,program:'pumpfun',signature:'3'.repeat(86)+'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[i%57]+'4',eventKey:'event-'+i,slot:100+i,chainAt:NOW+i*1000,receivedAt:NOW+i*1000+10,segment:'s',side:'buy',baseRaw:'1000000',quoteRaw:'1000000000',quoteSymbol:'SOL',quoteDecimals:9,grossUsd:10,...extra});
async function until(research,predicate){
 const start=Date.now();
 while(Date.now()-start<15000){research.scan();const snapshot=research.snapshot();if(predicate(snapshot))return snapshot;await wait(25)}
 throw Error('Worker acceptance timeout: '+JSON.stringify(research.snapshot().performance));
}
test('real worker pool indexes historical receipts, excludes stale rows, reads new receipts and survives restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi4-workers-')),file=join(dir,'wallet.sqlite');
 let store,research;
 try{
  store=new WalletStore({file});store.setConnected(true);
  assert.equal(store.observe(row(1,{segment:store.segment,grossUsd:1200})),true);
  assert.equal(store.observe(row(2,{wallet:other,segment:store.segment})),true);
  research=new WalletResearch({store,workerFile:file,workers:1});
  let s=await until(research,x=>x.scannedWallets===2);
  assert.equal(s.performance.mode,'WORKER_THREADS');assert.equal(s.performance.pending,0);
  assert.equal(s.categoryCounts.whales,1);assert.equal(s.progress.percent,100);
  assert.equal(store.observe(row(3,{segment:store.segment})),true);
  assert.equal(research.snapshot().scannedWallets,1);
  s=await until(research,x=>x.scannedWallets===2);
  assert.ok(s.performance.incrementalReads>=1);
  assert.equal(research.currentProfile(wallet).observations,2);
  assert.equal(research.currentProfile(wallet).compute.receiptsRead,1);
  await research.close();research=null;store.close();store=null;
  store=new WalletStore({file});research=new WalletResearch({store,workerFile:file,workers:1});
  assert.equal(research.snapshot().scannedWallets,2);
  assert.equal(research.snapshot().performance.pending,0);
 }finally{await research?.close();store?.close();rmSync(dir,{recursive:true,force:true})}
});
test('prospective evidence rejects late old slots and preselection mints',()=>{
 const fresh='9'.repeat(44),old='A'.repeat(44),cohort={selectedAt:NOW+5000,cutoffSlot:105,selectedObservations:1};
 const rs=[row(1,{mint:old}),row(6,{mint:old}),row(7,{mint:old,side:'sell',grossUsd:20}),
 row(8,{mint:fresh}),row(9,{mint:fresh,side:'sell',grossUsd:20}),row(10,{mint:'B'.repeat(44),slot:104})];
 const x=forwardEvidence(rs,cohort);
 assert.equal(x.futureReceipts,2);assert.equal(x.matchedMints,1);assert.equal(x.grossPnlUsd,10);
 assert.equal(x.exploratorySignP,null);assert.equal(x.netProfitVerified,false);
});
test('audit export preserves consistent receipt counts, manifest hash and raw evidence tables',()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi4-export-')),file=join(dir,'wallet.sqlite'),out=join(dir,'audit.ndjson');
 let store,research;
 try{
  store=new WalletStore({file});store.setConnected(true);
  research=new WalletResearch({store});assert.equal(store.observe(row(1,{segment:store.segment})),true);
  research.scan();
  const p=spawnSync(process.execPath,['scripts/export-mi4-wallet.mjs','--db',file,'--out',out,'--no-live'],{encoding:'utf8',timeout:20000});
  assert.equal(p.status,0,p.stderr);
  const raw=readFileSync(out,'utf8'),lines=raw.trimEnd().split('\n'),footer=JSON.parse(lines.at(-1));
  assert.equal(JSON.parse(lines[0]).schema,'MI4-WALLET-AUDIT-1');
  assert.equal(footer.counts.wallet_receipts,1);assert.equal(footer.integrity.receipts,footer.integrity.profileReceipts);
  assert.equal(footer.counts.wallet_reconcile_raw,0);
  assert.equal(footer.sha256PreviousLines,createHash('sha256').update(lines.slice(0,-1).join('\n')+'\n').digest('hex'));
 }finally{research?.close();store?.close();rmSync(dir,{recursive:true,force:true})}
});

test('incremental fingerprint equals batch calculation including late arrivals and ambiguous groups',()=>{
 const rows=[row(1),row(3,{side:'sell',grossUsd:15}),row(4,{mint:'9'.repeat(44),segment:'other'}),row(2,{side:'buy'}),row(5,{slot:103,side:'sell',grossUsd:20})];
 const acc=createFingerprintAccumulator(),all=[];
 for(const r of rows){all.push(r);acc.append([r]);const a=accountObservedTrades(all);assert.deepEqual(acc.result(a),fingerprint(all,a))}
});
