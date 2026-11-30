// DISC.4R.1: bounded read-only workers decode local raw transactions.
import {DatabaseSync} from 'node:sqlite';
import {parentPort,workerData} from 'node:worker_threads';
import {HISTORY_VERSION} from './wallet-history-accounting.mjs';
import {deriveLocalReplay,REPLAY_RAW_SQL,REPLAY_OBSERVED_SQL} from './wallet-history-local-replay.mjs';
const db=new DatabaseSync(workerData.file,{readOnly:true});
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
const raw=db.prepare(REPLAY_RAW_SQL),observed=db.prepare(REPLAY_OBSERVED_SQL);
parentPort.on('message',({id,tasks})=>{
 try{
  if(!Array.isArray(tasks)||!tasks.length||tasks.length>16||tasks.some(t=>t.version!==HISTORY_VERSION))throw Error('INVALID_REPLAY_BATCH');
  const results=[];db.exec('BEGIN');
  try{for(const task of tasks){const saved=raw.get(task.signature);results.push(deriveLocalReplay(task,saved,saved?.slot===task.slot?observed.all(task.wallet,task.signature):[]))}db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
  parentPort.postMessage({id,version:HISTORY_VERSION,results});
 }catch(e){parentPort.postMessage({id,error:String(e.message).slice(0,160)})}
});
