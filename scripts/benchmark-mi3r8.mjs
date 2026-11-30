// MI.3R.8H: offline benchmark using actual retained journal payloads.
// No network, no fabricated trades, no live-state mutation.
import {createReadStream,mkdtempSync,rmSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {NativeStore} from '../mi/native-store.mjs';
import {decodeNativeEvent} from '../mi/native-decoder.mjs';
const path=process.argv[2],max=Number(process.argv[3]||50000);
if(!path||!Number.isSafeInteger(max)||max<1||max>250000){console.error('Usage: npm run mi:throughput:benchmark -- <journal.ndjson> [max 1..250000]');process.exit(2)}
const dir=mkdtempSync(join(tmpdir(),'meme-mi3r8-benchmark-'));
let now=Date.now(),store;
const report={source:'ACTUAL_RETAINED_NATIVE_RECEIPTS',coverageComplete:false,lines:0,decodedPoolTrades:0,uniquePools:0,stored:0,duplicateReceipts:0,decodeMisses:0,readMs:0,writeMs:0,replayReadMs:0,replayedRows:0};
const targets=new Set();let start=performance.now();
try{
 store=new NativeStore({file:join(dir,'benchmark.sqlite'),now:()=>now,maxPending:Math.max(1000,max)});
 const rl=createInterface({input:createReadStream(path),crlfDelay:Infinity});
 for await(const line of rl){
  report.lines++;
  if(!line.includes('"mi3_unknown_events"')&&!line.includes('"mi3_native_event"'))continue;
  let row;try{row=JSON.parse(line)}catch{continue}
  const payloads=row.type==='mi3_unknown_events'?row.payloads:row.type==='mi3_native_event'?[{program:row.program,payload:row.payloadHex}]:[];
  const occurrences=new Map();
  for(const p of payloads||[]){
   if(p.program!=='pumpswap'||typeof p.payload!=='string'||!/^([0-9a-f]{2})+$/i.test(p.payload)||p.payload.length>32768)continue;
   const bytes=Buffer.from(p.payload,'hex'),disc=bytes.subarray(0,8).toString('hex');
   if(!['67f4521f2cf57777','3e2f370aa503dc2a'].includes(disc))continue;
   const event=decodeNativeEvent('pumpswap',bytes);
   if(!event){report.decodeMisses++;continue}
   const pool=event.fields.pool;if(!pool)continue;
   if(!Number.isSafeInteger(row.slot)||!Number.isFinite(row.at)||typeof row.signature!=='string')continue;
   now=Math.max(now,row.at);
   const hash=createHash('sha256').update(bytes).digest('hex');
   const occ=(occurrences.get(hash)||0)+1;occurrences.set(hash,occ);
   const key=row.eventKey||row.signature+':pumpswap:'+hash+':'+occ;
   const target='pool:'+pool;targets.add(target);
   report.decodedPoolTrades++;
   const begin=performance.now();
   const added=store.append(target,{...event,payload:p.payload},{key,slot:row.slot,at:row.at,signature:row.signature});
   report.writeMs+=performance.now()-begin;
   if(added)report.stored++;else report.duplicateReceipts++;
   if(report.decodedPoolTrades>=max)break;
  }
  if(report.decodedPoolTrades>=max){rl.close();break}
 }
 report.readMs=performance.now()-start;
 report.uniquePools=targets.size;start=performance.now();
 for(const target of targets)report.replayedRows+=store.take(target,0).length;
 report.replayReadMs=performance.now()-start;
 report.store=store.status();report.integrityPass=report.replayedRows===report.stored&&report.store.pendingDropped===0&&report.store.writeErrors===0;
 report.note='Local spool and decoder benchmark only. Not full chain coverage, network latency or a trading backtest.';
 console.log(JSON.stringify(report,null,2));if(!report.integrityPass)process.exitCode=1;
}finally{store?.close();rmSync(dir,{recursive:true,force:true})}
