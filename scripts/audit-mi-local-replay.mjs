// Compact read-only migration coverage audit. No raw payloads or addresses.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {HISTORY_VERSION} from '../mi/wallet-history-accounting.mjs';
const args=process.argv.slice(2),arg=k=>args.includes(k)?args[args.indexOf(k)+1]:null;
const file=resolve(arg('--db')||process.env.MI_WALLET_DB||'.data/mi4/wallets.sqlite');
if(!existsSync(file))throw Error('WALLET_DB_NOT_FOUND');
const db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
let result;
try{
 const q=s=>db.prepare(s),version=HISTORY_VERSION;
 const coverage=q(`SELECT COUNT(*) AS listed,
 COALESCE(SUM(r.signature IS NULL),0) AS missingRaw,
 COALESCE(SUM(r.signature IS NOT NULL AND r.slot<>s.slot),0) AS rawSlotMismatch,
 COALESCE(SUM(r.slot=s.slot),0) AS eligibleLocal,
 COALESCE(SUM(r.slot=s.slot AND e.version=? AND e.slot=s.slot),0) AS currentLocal,
 COALESCE(SUM(r.slot=s.slot AND (e.version IS NULL OR e.version<>? OR e.slot<>s.slot) AND j.status='PENDING'),0) AS pendingLocal,
 COALESCE(SUM(r.slot=s.slot AND (e.version IS NULL OR e.version<>? OR e.slot<>s.slot) AND j.status='UNRESOLVED_LOCAL_EVIDENCE'),0) AS unresolvedLocal,
 COALESCE(SUM(r.slot=s.slot AND (e.version IS NULL OR e.version<>? OR e.slot<>s.slot) AND (j.status IS NULL OR j.status NOT IN ('PENDING','UNRESOLVED_LOCAL_EVIDENCE'))),0) AS unqueuedLocal
 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet
 LEFT JOIN wallet_history_raw r ON r.signature=s.signature
 LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature
 LEFT JOIN wallet_history_reprocess j ON j.wallet=s.wallet AND j.signature=s.signature AND j.version=? AND j.slot=s.slot`).get(version,version,version,version,version);
 const jobs=q('SELECT status,COUNT(*) AS count FROM wallet_history_reprocess WHERE version=? GROUP BY status').all(version);
 const failures=q("SELECT f.reason,COUNT(*) AS count FROM wallet_history_reprocess_failures f JOIN wallet_history_reprocess j ON j.wallet=f.wallet AND j.signature=f.signature AND j.version=f.version WHERE f.version=? AND j.status='UNRESOLVED_LOCAL_EVIDENCE' GROUP BY f.reason").all(version);
 const checkpoint=q('SELECT value FROM wallet_history_meta WHERE key=?').get('local-seed:'+version+':DISC4R1')?.value??null;
 const orphanOldEvidence=q('SELECT COUNT(*) AS n FROM wallet_history_evidence e WHERE e.version<>? AND NOT EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE s.wallet=e.wallet AND s.signature=e.signature AND s.slot=e.slot)').get(version).n;
 const localMigrationVerified=checkpoint==='DONE'&&coverage.eligibleLocal===coverage.currentLocal&&coverage.unqueuedLocal===0&&coverage.pendingLocal===0&&coverage.unresolvedLocal===0&&orphanOldEvidence===0&&jobs.every(x=>!['PENDING','UNRESOLVED_LOCAL_EVIDENCE'].includes(x.status)||x.count===0);
 result={schema:'DISC4R1-LOCAL-REPLAY-AUDIT-1',exportedAt:new Date().toISOString(),version,checkpoint,coverage,jobs,failures,orphanOldEvidence,localMigrationVerified,coverageComplete:false,netProfitVerified:false};
 db.exec('COMMIT');
}finally{db.close()}
const out=resolve(arg('--out')||'meme-disc4r1-audit-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json');
writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(result,null,2));console.log(out);
