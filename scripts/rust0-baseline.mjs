// RUST.0: real retained transaction replay benchmark; no network or production writes.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {copyFile,mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve,dirname,relative,isAbsolute,sep} from 'node:path';
import {tmpdir,availableParallelism,totalmem,platform,arch,release,cpus} from 'node:os';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {verifySnapshot,REFERENCE_COMMIT} from './rust0-preservation.mjs';
import {deriveLocalReplay,REPLAY_RAW_SQL,REPLAY_OBSERVED_SQL} from '../mi/wallet-history-local-replay.mjs';
import {HISTORY_VERSION} from '../mi/wallet-history-accounting.mjs';
// Stable sorted-key UTF-8 JSON, one LF per record. No raw evidence in report.
export function canonical(value){
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(v=>canonical(v)??'null').join(',')+']';
 return '{'+Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
const hash=()=>createHash('sha256'),add=(h,v)=>h.update(canonical(v)+'\n');
const quoted=s=>'"'+s.replaceAll('"','""')+'"';
function inspect(db){
 const start=performance.now(),quick=db.prepare('PRAGMA quick_check').all().map(x=>Object.values(x)[0]);
 if(quick.length!==1||quick[0]!=='ok')throw Error('SQLITE_QUICK_CHECK_FAILED');
 const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
 const tables={};for(const t of schema.filter(x=>x.type==='table'))tables[t.name]={rows:db.prepare('SELECT COUNT(*) AS n FROM '+quoted(t.name)).get().n,columns:db.prepare('PRAGMA table_info('+quoted(t.name)+')').all()};
 return {quickCheck:quick,sqliteVersion:db.prepare('SELECT sqlite_version() AS version').get().version,schema,tables,elapsedMs:performance.now()-start};
}
function group(db,table,column){return db.prepare('SELECT '+quoted(column)+' AS value,COUNT(*) AS n FROM '+quoted(table)+' GROUP BY '+quoted(column)+' ORDER BY '+quoted(column)).all()}
export function benchmark(db,limit=10000){
 if(!Number.isSafeInteger(limit)||limit<1)throw Error('INVALID_SAMPLE_COUNT');
 const count=db.prepare('SELECT COUNT(*) AS n FROM wallet_history_signatures s JOIN wallet_history_raw r ON r.signature=s.signature AND r.slot=s.slot').get().n;
 const pairs=db.prepare('SELECT s.wallet,s.signature,s.slot FROM wallet_history_signatures s JOIN wallet_history_raw r ON r.signature=s.signature AND r.slot=s.slot ORDER BY s.wallet,s.signature LIMIT ?');
 const raw=db.prepare(REPLAY_RAW_SQL),observed=db.prepare(REPLAY_OBSERVED_SQL),inputs=hash(),outputs=hash(),statuses={},failures={};
 let n=0,qualified=0,partial=0,readMs=0,decodeMs=0,hashMs=0;
 const before=process.memoryUsage(),cpu=process.cpuUsage(),start=performance.now();let peakRss=before.rss;
 for(const row of pairs.iterate(limit)){
  const task={...row,version:HISTORY_VERSION};let t=performance.now(),saved=raw.get(task.signature),receipts=observed.all(task.wallet,task.signature);readMs+=performance.now()-t;
  t=performance.now();const result=deriveLocalReplay(task,saved,receipts);decodeMs+=performance.now()-t;
  t=performance.now();add(inputs,{task,raw:saved.record,receipts});add(outputs,{task,evidence:result.evidence,reason:result.reason});hashMs+=performance.now()-t;
  if(result.evidence){const status=result.evidence.status??'UNKNOWN';statuses[status]=(statuses[status]||0)+1;if(result.evidence.trade)qualified++;if(result.evidence.balance?.tokenEvidencePartial)partial++}
  else{const reason=result.reason??'UNKNOWN';failures[reason]=(failures[reason]||0)+1}
  n++;if(n%128===0)peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 const elapsedMs=performance.now()-start,after=process.memoryUsage();peakRss=Math.max(peakRss,after.rss);
 if(n!==Math.min(count,limit)||n===0)throw Error('NO_OR_INCOMPLETE_REAL_REPLAY_INPUT');
 return {workload:'RETAINED_WALLET_SIGNATURE_RAW_PAIRS',selection:'ORDER BY wallet,signature LIMIT requested; exact matching slot; all eligible pairs if --all',requested:limit,eligiblePairs:count,processed:n,qualifiedTradeCandidates:qualified,partialBalanceEvidence:partial,statuses,failures,inputSha256:inputs.digest('hex'),outputSha256:outputs.digest('hex'),elapsedMs,readMs,decodeMs,hashMs,recordsPerSecond:n*1000/elapsedMs,cpuMicros:process.cpuUsage(cpu),memory:{startRss:before.rss,sampledPeakRss:peakRss,endRss:after.rss,endHeapUsed:after.heapUsed},mode:'SINGLE_PROCESS_READ_ONLY_REFERENCE',notLiveSchedulerThroughput:true};
}
async function openScratch(snapshot,scratch,relativePath){
 const from=join(snapshot,'data',relativePath),to=join(scratch,relativePath);await mkdir(dirname(to),{recursive:true});await copyFile(from,to);
 // Preserve committed WAL data; recreate SHM in the disposable scratch directory.
 if(existsSync(from+'-wal'))await copyFile(from+'-wal',to+'-wal');
 const db=new DatabaseSync(to,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');return db;
}
export async function baseline(snapshot,{limit=10000,output}={}){
 snapshot=resolve(snapshot);
 if(output){output=resolve(output);const inside=(parent,child)=>{const p=relative(parent,child);return p===''||(!isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep))};if(inside(snapshot,output)||inside(resolve('.data'),output))throw Error('REPORT_MUST_BE_OUTSIDE_DATA_AND_BACKUP')}
 const manifest=await verifySnapshot(snapshot);
 const scratch=await mkdtemp(join(tmpdir(),'meme-rust0-'));let native,wallet;
 try{
  native=await openScratch(snapshot,scratch,'mi3/native.sqlite');wallet=await openScratch(snapshot,scratch,'mi4/wallets.sqlite');
  const nativeInventory=inspect(native),walletInventory=inspect(wallet);
  const coverage={historyEvidenceVersions:group(wallet,'wallet_history_evidence','version'),historyJobs:group(wallet,'wallet_history_jobs','status'),reprocessJobs:wallet.prepare('SELECT version,status,COUNT(*) AS n FROM wallet_history_reprocess GROUP BY version,status ORDER BY version,status').all(),reconciliationJobs:group(wallet,'wallet_reconcile_jobs','status'),profileReceipts:wallet.prepare('SELECT COALESCE(SUM(buys+sells),0) AS n FROM wallet_profiles').get().n};
  const replay=benchmark(wallet,limit);
  const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const report={schema:'RUST0-BASELINE-1',referenceCommit:REFERENCE_COMMIT,toolCommit:commit,createdAt:new Date().toISOString(),historyVersion:HISTORY_VERSION,snapshotManifestSha256:hash().update(await readFile(join(snapshot,'manifest.json'))).digest('hex'),snapshotBytes:manifest.totalBytes,hardware:{platform:platform(),arch:arch(),osRelease:release(),cpu:cpus()[0]?.model,logicalCpus:availableParallelism(),ramBytes:totalmem(),node:process.version},native:nativeInventory,wallet:walletInventory,coverage,replay,productionDataTouched:false,rpcRequests:0,coverageComplete:false,netProfitVerified:false,tradingEnabled:false};
  native.exec('COMMIT');wallet.exec('COMMIT');
  if(output){await mkdir(dirname(output),{recursive:true});await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})}return report;
 }finally{try{native?.close()}finally{try{wallet?.close()}finally{await rm(scratch,{recursive:true,force:true})}}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const args=process.argv.slice(2),snapshot=args.shift();if(!snapshot)throw Error('Usage: rust0-baseline.mjs SNAPSHOT [--samples N | --all] [--out FILE]');
  let limit=10000,output=resolve('audit-exports','rust0-baseline-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json'),chosen=false;
  while(args.length){const k=args.shift();if(k==='--out'&&args.length)output=resolve(args.shift());else if(k==='--all'&&!chosen){limit=Number.MAX_SAFE_INTEGER;chosen=true}else if(k==='--samples'&&!chosen&&args.length){limit=Number(args.shift());chosen=true}else throw Error('INVALID_ARGUMENT')}
  if(!Number.isSafeInteger(limit)||limit<1)throw Error('INVALID_SAMPLE_COUNT');
  const r=await baseline(snapshot,{limit,output});console.log(JSON.stringify({output,referenceCommit:r.referenceCommit,replay:r.replay,coverage:r.coverage},null,2));
 }catch(e){console.error(e.message);process.exitCode=1}
}
