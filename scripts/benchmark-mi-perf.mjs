// PERF.8: isolated synthetic storage workload, never writes to production.
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const rows=Number(process.argv[2]||100000),duration=Number(process.argv[3]||10);
if(!Number.isSafeInteger(rows)||rows<1||rows>5000000||!Number.isSafeInteger(duration)||duration<1||duration>86400)throw Error('Usage: npm run mi:perf:stress -- [rows 1..5000000] [seconds 1..86400]');
const dir=await mkdtemp(join(tmpdir(),'mi-perf-stress-')),file=join(dir,'wallet.sqlite'),now=Date.now();
let store,research,history;
const samples=[],timer=monitorEventLoopDelay({resolution:20});timer.enable();
const timing=(label,fn)=>{const start=performance.now(),value=fn();samples.push({label,ms:performance.now()-start});return value};
const key=i=>{const b=Buffer.alloc(32,7);b.writeUInt32LE(i);return base58Encode(b)};
const sig=i=>{const b=Buffer.alloc(64,9);b.writeUInt32LE(i);return base58Encode(b)};
const mint=key(7),pair=key(8),focus=key(1);
try{
 store=timing('initial database',()=>new WalletStore({file}));store.setConnected(true);
 const nWallets=Math.max(1,Math.min(100000,Math.ceil(rows/20)));
 const start=performance.now();
 for(let offset=0;offset<rows;offset+=1000){
  store.db.exec('BEGIN IMMEDIATE');
  try{for(let i=offset;i<Math.min(rows,offset+1000);i++){
   const receipt={wallet:key(i%nWallets+1),mint,pair,program:'pumpfun',signature:sig(i),eventKey:'fixture-'+i,slot:i+1,chainAt:now,receivedAt:now,segment:store.segment,side:i%2?'buy':'sell',baseRaw:'1000000',quoteRaw:'10000000',quoteSymbol:'SOL',quoteDecimals:9,grossUsd:1};
   if(!store.observe(receipt))throw Error('FIXTURE_RECEIPT_REJECTED');
  }store.db.exec('COMMIT')}catch(e){store.db.exec('ROLLBACK');throw e}
  if(offset%100000===0)await wait(0);
 }
 console.log(JSON.stringify({fixture:true,rows,wallets:nWallets,seedMs:Math.round(performance.now()-start)}));
 store.close();store=null;
 store=timing('restart wallet database',()=>new WalletStore({file}));
 research=timing('restart wallet research',()=>new WalletResearch({store,workerFile:file,workers:2}));
 history=timing('restart history',()=>new WalletHistory({store,research,autoLimit:0,workerFile:file,recoveryOptions:{focusWallet:focus}}));
 history.track(focus);
 // Missing-job repair uses signatures rather than raw market fixtures.
 const histories=Math.min(rows,100000);
 history.atomic(()=>{for(let i=1;i<=histories;i++)history.st.insertSig.run(focus,sig(i),i,Math.floor(now/1000),null,now)});
 const started=performance.now();timer.reset();
 let passes=0;
 while(performance.now()-started<duration*1000){
  timing('maintenance pass',()=>{research.scan();history.auto()});
  if(passes%10===0)timing('dashboard snapshots',()=>({research:research.snapshot(),history:history.snapshot()}));
  passes++;await wait(100);
 }
 const rss=process.memoryUsage(),storage=await stat(file);
 const report={fixture:true,rows,historySignatures:histories,passes,durationSeconds:duration,databaseBytes:storage.size,rssBytes:rss.rss,heapUsedBytes:rss.heapUsed,
  eventLoopP95Ms:timer.percentile(95)/1e6,eventLoopP99Ms:timer.percentile(99)/1e6,eventLoopMaxMs:timer.max/1e6,
  timings:Object.fromEntries([...new Set(samples.map(x=>x.label))].map(label=>{const a=samples.filter(x=>x.label===label).map(x=>x.ms).sort((a,b)=>a-b);return [label,{count:a.length,meanMs:a.reduce((n,x)=>n+x,0)/a.length,p95Ms:a[Math.floor((a.length-1)*.95)],maxMs:a.at(-1)}]})),
  repairComplete:history.fastRecovery.repairDone,researchSeedComplete:research.pool.seedDone,acceptedReceipts:store.st.tradeCount.get().n,expectedReceipts:rows,productionDataTouched:false,tradingEnabled:false};
 if(report.acceptedReceipts!==rows)throw Error('RECEIPT_COUNT_REGRESSION');
 console.log(JSON.stringify(report,null,2));
}finally{timer.disable();await history?.close();await research?.close();store?.close();await rm(dir,{recursive:true,force:true})}
