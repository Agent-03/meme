// MI.3A: decode Anchor event bytes, scoped to the actual executing program.
import {PROGRAMS} from './helius-collector.mjs';
import {NATIVE_SCHEMAS,NATIVE_VARIANTS,IDL_BLOBS,KNOWN_EVENT_DISCRIMINATORS} from './native-schema.mjs';
export {IDL_BLOBS};
const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const CPI=Buffer.from('e445a52e51cb9a1d','hex');
const programOf=id=>Object.keys(PROGRAMS).find(p=>PROGRAMS[p]===id);
export function base58Encode(bytes){
 let n=0n;for(const b of bytes)n=(n<<8n)+BigInt(b);
 let out='';while(n){out=B58[Number(n%58n)]+out;n/=58n}
 for(const b of bytes){if(b!==0)break;out='1'+out}
 return out;
}
export function base58Decode(s){
 if(typeof s!=='string'||s.length>20000||!s.length)return null;
 let n=0n;for(const c of s){const v=B58.indexOf(c);if(v<0)return null;n=n*58n+BigInt(v)}
 let hex=n.toString(16);if(hex.length%2)hex='0'+hex;
 const body=n?Buffer.from(hex,'hex'):Buffer.alloc(0);
 return Buffer.concat([Buffer.alloc(s.match(/^1*/)[0].length),body]);
}
function readFields(program,fields,bytes,state){
 const take=n=>{if(n<0||state.i+n>bytes.length)throw Error('TRUNCATED_EVENT');const v=bytes.subarray(state.i,state.i+n);state.i+=n;return v};
 const read=t=>{
  if(t==='pubkey')return base58Encode(take(32));
  if(t==='bool'){const v=take(1)[0];if(v>1)throw Error('BOOL');return !!v}
  if(t==='u8')return take(1)[0];
  if(t==='u16')return take(2).readUInt16LE();
  if(t==='u64')return take(8).readBigUInt64LE().toString();
  if(t==='i64')return take(8).readBigInt64LE().toString();
  if(t==='i128'){const b=take(16);return ((b.readBigInt64LE(8)<<64n)+b.readBigUInt64LE()).toString()}
  if(t==='string'){const n=take(4).readUInt32LE();if(n>1024)throw Error('STRING_LIMIT');return new TextDecoder('utf-8',{fatal:true}).decode(take(n))}
  if(t?.vec){const n=take(4).readUInt32LE();if(n>128)throw Error('VECTOR_LIMIT');return Array.from({length:n},()=>read(t.vec))}
  if(t?.defined){const def=NATIVE_SCHEMAS[program][t.defined.name];if(!def)throw Error('TYPE');return readFields(program,def.fields,bytes,state)}
  throw Error('UNSUPPORTED_TYPE');
 };
 return Object.fromEntries(fields.map(([name,type])=>[name,read(type)]));
}
export function decodeNativeEvent(program,bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<8||bytes.length>16384||!NATIVE_SCHEMAS[program])return null;
 const versions=[{blob:IDL_BLOBS[program],schemas:NATIVE_SCHEMAS[program]},...NATIVE_VARIANTS[program]];
 for(const version of versions)for(const [name,schema] of Object.entries(version.schemas)){
  if(!schema.discriminator||!bytes.subarray(0,8).equals(Buffer.from(schema.discriminator)))continue;
  try{
   const state={i:8},fields=readFields(program,schema.fields,bytes,state);
   if(state.i===bytes.length)return {program,name,fields,schemaBlob:version.blob};
   // Audit 2026-11-29: live AMM Buy/Sell have exactly one additional
   // eight-byte suffix after the latest published layout. Preserve opaque
   // bytes; do not infer a fee, reserve or supply from undocumented bytes.
   if(program==='pumpswap'&&['BuyEvent','SellEvent'].includes(name)&&
    version.blob===IDL_BLOBS[program]&&bytes.length-state.i===8&&
    (name==='SellEvent'?bytes.length===449:[497,500,508,512,515].includes(bytes.length)))
    return {program,name,fields,schemaBlob:version.blob,layout:'AUDIT_OBSERVED_OPAQUE_TAIL_8',
     opaqueTailHex:bytes.subarray(state.i).toString('hex')};
  }catch{}
 }
 return null;
}
function knownNonMarket(program,bytes){
 const name=KNOWN_EVENT_DISCRIMINATORS[program]?.[bytes.subarray(0,8).toString('hex')];
 return !!name&&!NATIVE_SCHEMAS[program][name]&&name!=='PostCompleteBuyEvent';
}
export function decodeLogEvents(logs){
 const stack=[],events=[],unknown=[];let rejected=0,ignored=0,truncated=false,failedInvocation=false;
 for(const line of Array.isArray(logs)?logs:[]){
  if(typeof line!=='string')continue;
  if(/log truncated/i.test(line)){truncated=true;continue}
  let m=line.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/);
  if(m){
   const depth=Number(m[2]);
   if(depth<1||depth>64||depth!==stack.length+1){stack.length=0;truncated=true;continue}
   stack.push({id:m[1],events:[]});continue;
  }
  m=line.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) (success|failed(?::.*)?)$/);
  if(m){
   if(stack.at(-1)?.id!==m[1]){stack.length=0;truncated=true;continue}
   const frame=stack.pop();
   if(m[2]==='success'){
    if(stack.length)stack.at(-1).events.push(...frame.events);
    else events.push(...frame.events);
   }else failedInvocation=true;
   continue;
  }
  const program=programOf(stack.at(-1)?.id);
  m=line.match(/^Program data: ([A-Za-z0-9+/]+={0,2})$/);
  if(!program||!m||m[1].length>22000)continue;
  const bytes=Buffer.from(m[1],'base64'),event=decodeNativeEvent(program,bytes);
  if(event)stack.at(-1).events.push({...event,payload:bytes.toString('hex')});
  else if(knownNonMarket(program,bytes))ignored++;
  else {rejected++;if(unknown.length<16)unknown.push({program,payload:bytes.toString('hex')})}
 }
 return {events,rejected,ignored,unknown,failedInvocation,truncated:truncated||stack.length!==0};
}
export function decodeTransactionEvents(tx){
 if(tx?.meta?.err!==null)return {events:[],rejected:0,truncated:false};
 const log=decodeLogEvents(tx.meta.logMessages),inner=[];
 // A successful outer transaction may catch an inner invocation failure.
 // In that case only fully successful scoped log frames are admitted.
 if(log.failedInvocation)return log;
 const groups=tx.meta.innerInstructions||[];
 for(const group of groups)for(const ix of group.instructions||[]){
  const program=programOf(ix.programId);
  if(!program||typeof ix.data!=='string')continue;
  const bytes=base58Decode(ix.data);
  if(!bytes||!bytes.subarray(0,8).equals(CPI))continue;
  const payload=bytes.subarray(8),event=decodeNativeEvent(program,payload);
  if(event)inner.push({...event,payload:payload.toString('hex')});else if(knownNonMarket(program,payload))log.ignored++;else {log.rejected++;if(log.unknown.length<16)log.unknown.push({program,payload:payload.toString('hex')})}
 }
 // Full CPI evidence takes precedence. Match log duplicates by occurrence,
 // not by a single payload set (identical trades can occur more than once).
 const counts=new Map();
 for(const e of inner){const key=e.program+e.payload;counts.set(key,(counts.get(key)||0)+1)}
 const extra=log.events.filter(e=>{const k=e.program+e.payload,n=counts.get(k)||0;if(n){counts.set(k,n-1);return false}return true});
 // Mixed paths cannot establish canonical event order, preserve provenance.
 return {...log,events:inner.length?[...inner,...extra]:log.events};
}
