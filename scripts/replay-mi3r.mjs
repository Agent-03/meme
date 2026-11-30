// Replay retained native unknown-event receipts. Read-only, no network or credentials.
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {decodeNativeEvent} from '../mi/native-decoder.mjs';
import {KNOWN_EVENT_DISCRIMINATORS,NATIVE_SCHEMAS} from '../mi/native-schema.mjs';
const path=process.argv[2];
if(!path){console.error('Usage: node scripts/replay-mi3r.mjs <journal.ndjson>');process.exit(2)}
const result={source:'RETAINED_JOURNAL_ONLY',coverageComplete:false,lines:0,invalidLines:0,unknownPayloads:0,recovered:0,ignored:0,unresolved:0,byEvent:{},unresolvedByDiscriminator:{}};
for await(const line of createInterface({input:createReadStream(path),crlfDelay:Infinity})){
 result.lines++;
 if(!line.includes('"mi3_unknown_events"'))continue;
 let row;try{row=JSON.parse(line)}catch{result.invalidLines++;continue}
 if(row.type!=='mi3_unknown_events'||!Array.isArray(row.payloads))continue;
 for(const p of row.payloads){
  result.unknownPayloads++;
  if(typeof p.payload!=='string'||p.payload.length>32768||!/^([0-9a-f]{2})+$/i.test(p.payload)){result.unresolved++;continue}
  const bytes=Buffer.from(p.payload,'hex'),event=decodeNativeEvent(p.program,bytes),disc=bytes.subarray(0,8).toString('hex');
  if(event){result.recovered++;const k=event.program+':'+event.name;result.byEvent[k]=(result.byEvent[k]||0)+1;continue}
  const name=KNOWN_EVENT_DISCRIMINATORS[p.program]?.[disc];
  if(name&&!NATIVE_SCHEMAS[p.program]?.[name]&&name!=='PostCompleteBuyEvent'){result.ignored++;continue}
  result.unresolved++;const k=p.program+':'+disc+':'+bytes.length;
  if(Object.keys(result.unresolvedByDiscriminator).length<1000||Object.hasOwn(result.unresolvedByDiscriminator,k))result.unresolvedByDiscriminator[k]=(result.unresolvedByDiscriminator[k]||0)+1;
 }
}
console.log(JSON.stringify(result,null,2));
