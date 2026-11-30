import {DatabaseSync} from 'node:sqlite';
import {parentPort,workerData} from 'node:worker_threads';
import {analyzeHistory} from './wallet-history-analysis.mjs';
const db=new DatabaseSync(workerData.file,{readOnly:true});
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=3000');
parentPort.on('message',({wallet,now})=>{
 try{parentPort.postMessage({wallet,result:analyzeHistory(db,wallet,now)})}
 catch(e){parentPort.postMessage({wallet,error:String(e.message).slice(0,160)})}
});
