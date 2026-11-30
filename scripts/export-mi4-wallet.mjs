// Consistent, read-only export of the full wallet research database.
import {DatabaseSync} from 'node:sqlite';
import {createWriteStream,readFileSync,existsSync,mkdirSync,renameSync,rmSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2),arg=(k)=>{const i=args.indexOf(k);return i<0?undefined:args[i+1]};
function envValue(k){
 if(process.env[k])return process.env[k];
 try{for(const line of readFileSync(resolve(root,'.env'),'utf8').split(/\r?\n/)){
  const m=line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);if(!m||m[1]!==k)continue;
  let v=m[2].trim();if(v.startsWith('"')&&v.endsWith('"')||v.startsWith("'")&&v.endsWith("'"))v=v.slice(1,-1);else v=v.replace(/\s+#.*$/,'');return v;
 }}catch{}return undefined;
}
const file=resolve(root,arg('--db')||envValue('MI_WALLET_DB')||'.data/mi4/wallets.sqlite');
const port=Number(arg('--port')||envValue('PORT')||8788);
const out=resolve(arg('--out')||resolve(root,'exports','meme-mi4-wallet-audit-'+new Date().toISOString().replace(/[:.]/g,'-')+'.ndjson'));
if(!existsSync(file))throw Error('Wallet database does not exist. Run the live wallet collector first.');
if(existsSync(out))throw Error('Export already exists: '+out);
mkdirSync(dirname(out),{recursive:true});
const temp=out+'.partial';
let live=null,commit=null;
try{commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}catch{}
if(!args.includes('--no-live')&&Number.isInteger(port)&&port>0&&port<=65535){
 try{
  const get=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()};
  const [s,r]=await Promise.all([get('/api/mi/status'),get('/api/mi/wallet-research')]);
  // Select operational fields only. Never export environment files,
  // credentials, URLs, raw config or arbitrary provider response errors.
  live={at:Date.now(),rpc:{quota:s.quota,counters:s.counters,connected:s.connected},walletIntelligence:s.walletIntelligence,native:s.native?{connected:s.native.connected,counters:s.native.counters}:null,
   identityRecovery:s.identityRecovery,identityStore:s.identityStore,tokens:s.tokens,activeTotal:s.activeTotal,
   research:{version:r.version,performanceVersion:r.performanceVersion,progress:r.progress,performance:r.performance,clustering:r.clustering,observedHistoryCoverage:r.observedHistoryCoverage,categoryCounts:r.categoryCounts,forwardCohorts:r.forwardCohorts,history:r.history,counters:r.counters,reconciliation:r.reconciliation,
    qualifiedWallets:r.qualifiedWallets,totalWallets:r.totalWallets,indexedEver:r.indexedEver,historyLimitExcluded:r.historyLimitExcluded}};
 }catch{live={unavailable:true}}
}
const db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
const tables=['wallet_receipts','wallet_profiles','wallet_segments','wallet_research','wallet_research_dirty','wallet_research_cluster_snapshot','wallet_watch','wallet_forward_cohort','wallet_reconcile_jobs','wallet_reconciliations','wallet_reconcile_raw','wallet_history_targets','wallet_history_signatures','wallet_history_jobs','wallet_history_raw','wallet_history_evidence','wallet_history_revision','wallet_history_analysis','wallet_history_cohort','wallet_history_meta','wallet_history_reprocess','wallet_history_reprocess_failures','wallet_history_ranges','wallet_history_range_splits','wallet_history_range_children','wallet_history_range_receipts','wallet_history_order','wallet_history_block_order','wallet_history_block_jobs','wallet_history_owned_accounts','wallet_history_owned_snapshots','wallet_history_owned_snapshot_receipts','wallet_history_account_scan','wallet_history_account_candidates'];
const hash=createHash('sha256'),counts={},missing=[];
function line(value){const s=JSON.stringify(value)+'\n';hash.update(s);return s}
async function* rows(){
 const quick=db.prepare('PRAGMA quick_check').all();
 const available=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name));
 yield line({type:'manifest',schema:'MI4-WALLET-AUDIT-1',exportedAt:new Date().toISOString(),gitCommit:commit,node:process.version,live,quickCheck:quick,
  consistency:'Database tables share one read transaction; live status sampled before snapshot.',contains:'Public observed wallet addresses, trade receipts, raw public transactions, research and local watchlist preferences. No environment files or API credentials.'});
 for(const table of tables){
  if(!available.has(table)){missing.push(table);continue}
  counts[table]=0;
  for(const row of db.prepare('SELECT * FROM '+table+' ORDER BY rowid').iterate()){
   if(typeof row.record==='string'){try{row.record=JSON.parse(row.record)}catch{}}
   counts[table]++;
   yield line({type:'row',table,row});
  }
 }
 const integrity=available.has('wallet_profiles')&&available.has('wallet_receipts')?db.prepare('SELECT (SELECT COUNT(*) FROM wallet_receipts) AS receipts,COALESCE((SELECT SUM(buys+sells) FROM wallet_profiles),0) AS profileReceipts').get():null;
 yield JSON.stringify({type:'footer',counts,missing,integrity,sha256PreviousLines:hash.digest('hex')})+'\n';
}
try{
 await pipeline(Readable.from(rows()),createWriteStream(temp,{flags:'wx'}));
 db.exec('COMMIT');renameSync(temp,out);console.log(out);
}catch(e){try{db.exec('ROLLBACK')}catch{}rmSync(temp,{force:true});throw e}
finally{db.close()}
