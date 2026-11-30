// Optional offline, additive index maintenance. No VACUUM or DELETE.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
let configured=process.env.MI_WALLET_DB;
if(!configured)try{const m=readFileSync('.env','utf8').match(/^\s*MI_WALLET_DB\s*=\s*(.+)$/m);if(m)configured=m[1].trim().replace(/^['"]|['"]$/g,'')}catch{}
const file=resolve(process.argv[2]||configured||'.data/mi4/wallets.sqlite');
if(!existsSync(file))throw Error('WALLET_DB_NOT_FOUND');
const db=new DatabaseSync(file);
try{
 db.exec('PRAGMA busy_timeout=1000;');
 const indexes=[
  ['wallet_history_evidence_version_wallet','wallet_history_evidence','version,wallet'],
  ['wallet_history_jobs_status_priority_slot','wallet_history_jobs','status,priority DESC,slot,signature,next_at'],
  ['wallet_profiles_recent_stable','wallet_profiles','last_seen DESC,wallet'],
  ['wallet_profiles_volume_stable','wallet_profiles','gross_usd DESC,wallet']
 ];
 for(const [name,table,columns] of indexes){
  if(!db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(table))continue;
  const t=performance.now();
  db.exec('BEGIN IMMEDIATE');try{db.exec('CREATE INDEX IF NOT EXISTS '+name+' ON '+table+'('+columns+')');db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
  console.log(JSON.stringify({index:name,ms:Math.round(performance.now()-t)}));
 }
 // Bounded query planner statistics maintenance (not VACUUM).
 db.exec('PRAGMA analysis_limit=400; PRAGMA optimize');
 console.log(JSON.stringify({complete:true,rawDataRetained:true}));
}finally{db.close()}
