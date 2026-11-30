// PERF.4: CPU-heavy historical decoding is isolated from the HTTP/live thread.
// Read a consistent local snapshot; the owning thread validates the raw row
// identity and atomically publishes evidence. No RPC or write connection.
import {DatabaseSync} from 'node:sqlite';
import {parentPort,workerData} from 'node:worker_threads';
import {deriveHistoryEvidence,HISTORY_VERSION} from './wallet-history-accounting.mjs';
const db=new DatabaseSync(workerData.file,{readOnly:true});
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
const raw=db.prepare('SELECT rowid AS rawRowid,slot,record,fetched_at FROM wallet_history_raw WHERE signature=?');
const observed=db.prepare("SELECT record FROM wallet_receipts INDEXED BY wallet_receipts_wallet_signature WHERE wallet=? AND json_extract(record,'$.signature')=? LIMIT 1001");
parentPort.on('message',({id,tasks})=>{
 try{
  if(!Array.isArray(tasks)||tasks.length>16)throw Error('INVALID_REPLAY_BATCH');
  const results=[];db.exec('BEGIN');
  try{for(const task of tasks){
   const saved=raw.get(task.signature);
   const stamp=saved?{rawRowid:saved.rawRowid,fetchedAt:saved.fetched_at,slot:saved.slot}:null;
   let evidence=null;
   if(saved?.slot===task.slot){
    const rows=observed.all(task.wallet,task.signature).map(x=>JSON.parse(x.record));
    const inputs=rows.length<=1000?rows:[];
    evidence=deriveHistoryEvidence(JSON.parse(saved.record),{wallet:task.wallet,signature:task.signature,slot:task.slot,observed:inputs});
    if(evidence){evidence.observedReceiptKeys=inputs.map(x=>x.eventKey).sort();evidence.observedReceiptLimitExceeded=rows.length>1000}
   }
   results.push({task,stamp,evidence});
  }db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
  parentPort.postMessage({id,version:HISTORY_VERSION,results});
 }catch(e){parentPort.postMessage({id,error:String(e.message).slice(0,160)})}
});
