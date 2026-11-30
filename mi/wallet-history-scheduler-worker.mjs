import {DatabaseSync} from 'node:sqlite';
import {parentPort,workerData} from 'node:worker_threads';
import {performance} from 'node:perf_hooks';
import {SCHEDULER_SQL} from './wallet-history-scheduler-queries.mjs';
const db=new DatabaseSync(workerData.file,{readOnly:true});
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500');
const statements=Object.fromEntries(Object.entries(SCHEDULER_SQL).map(([key,sql])=>[key,db.prepare(sql)]));
parentPort.on('message',({id,name,params})=>{
 const start=performance.now();
 try{
  if(!Object.hasOwn(statements,name)||!Array.isArray(params))throw Error('UNKNOWN_SCHEDULER_QUERY');
  const rows=statements[name].all(...params);
  parentPort.postMessage({id,name,rows,ms:performance.now()-start});
 }catch(e){parentPort.postMessage({id,name,error:String(e.message).slice(0,120),ms:performance.now()-start})}
});
