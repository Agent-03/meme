// MI.3R.3: raw Solana account recovery, shared local RPC budget.
// No DAS, external indexer, inferred supply, or arbitrary pool selection.
import {createHash} from 'node:crypto';
import {PROGRAMS} from './helius-collector.mjs';
import {base58Decode,base58Encode} from './native-decoder.mjs';
import {safeHttps} from './token-intelligence.mjs';
const META='metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
const SPL='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SPL22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const P=(1n<<255n)-19n;
const mod=x=>(x%P+P)%P;
function pow(x,n){let a=1n;for(x=mod(x);n;n>>=1n,x=mod(x*x))if(n&1n)a=mod(a*x);return a}
const D=mod(-121665n*pow(121666n,P-2n));
function onCurve(b){
 const bytes=Buffer.from(b),sign=bytes[31]>>7;bytes[31]&=127;
 const y=BigInt('0x'+Buffer.from(bytes).reverse().toString('hex'));
 if(y>=P)return false;
 const y2=mod(y*y),den=mod(D*y2+1n);
 if(!den)return false;
 const x2=mod((y2-1n)*pow(den,P-2n));
 return x2===0n?!sign:pow(x2,(P-1n)/2n)===1n;
}
const pk=x=>{const b=base58Decode(x);if(b?.length!==32)throw Error('PUBKEY');return b};
export function pda(program,seeds){
 const p=pk(program);
 for(let bump=255;bump>=0;bump--){
  const b=createHash('sha256').update(Buffer.concat([...seeds,Buffer.from([bump]),p,Buffer.from('ProgramDerivedAddress')])).digest();
  if(!onCurve(b))return base58Encode(b);
 }
 throw Error('PDA');
}
export const curveOf=m=>pda(PROGRAMS.pumpfun,[Buffer.from('bonding-curve'),pk(m)]);
export const metadataOf=m=>pda(META,[Buffer.from('metadata'),pk(META),pk(m)]);
export const authorityOf=m=>pda(PROGRAMS.pumpfun,[Buffer.from('pool-authority'),pk(m)]);
export const canonicalPool=(mint,quote)=>pda(PROGRAMS.pumpswap,[Buffer.from('pool'),Buffer.alloc(2),pk(authorityOf(mint)),pk(mint),pk(quote===ZERO?SOL:quote)]);
const disc=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
function data(a,owner){if(!a||!Array.isArray(a.data)||a.data[1]!=='base64'||(owner&&a.owner!==owner))return null;const b=Buffer.from(a.data[0],'base64');return b.length<=200000?b:null}
const key=(b,i)=>base58Encode(b.subarray(i,i+32));
export function decodeCurve(a){
 const b=data(a,PROGRAMS.pumpfun);
 if(!b||b.length<49||!b.subarray(0,8).equals(disc('BondingCurve'))||b[48]>1)return null;
 return {supplyRaw:b.readBigUInt64LE(40).toString(),complete:!!b[48],
  creator:b.length>=81?key(b,49):ZERO,quoteMint:b.length>=115?key(b,83):ZERO};
}
export function decodePool(a,address){
 const b=data(a,PROGRAMS.pumpswap);
 if(!b||b.length<211||!b.subarray(0,8).equals(disc('Pool'))||b.readUInt16LE(9)!==0)return null;
 const creator=key(b,11),mint=key(b,43),quoteMint=key(b,75);
 try{if(creator!==authorityOf(mint)||canonicalPool(mint,quoteMint)!==address)return null}catch{return null}
 return {mint,quoteMint,pool:address};
}
function strings(b,off){
 const out=[];for(let i=0;i<3;i++){
  if(off+4>b.length)return null;const n=b.readUInt32LE(off);off+=4;
  if(n>1024||off+n>b.length)return null;
  out.push(b.subarray(off,off+n).toString('utf8').replace(/\0/g,'').trim());off+=n;
 }
 return {name:out[0],symbol:out[1],uri:out[2]};
}
export function decodeMint(a,mint){
 if(![SPL,SPL22].includes(a?.owner))return null;
 const b=data(a);if(!b||b.length<82||b[45]!==1||b[44]>18)return null;
 const result={supplyRaw:b.readBigUInt64LE(36).toString(),decimals:b[44],metadata:null};
 // Token-2022 TLV TokenMetadata extension, verified embedded mint.
 if(a.owner===SPL22&&b.length>166&&b[165]===1){
  for(let off=166;off+4<=b.length;){
   const type=b.readUInt16LE(off),len=b.readUInt16LE(off+2);off+=4;
   if(!len||off+len>b.length)break;
   if(type===19&&len>=64&&key(b,off+32)===mint)result.metadata=strings(b.subarray(off,off+len),64);
   off+=len;
  }
 }
 return result;
}
export function decodeMetadata(a,mint){
 const b=data(a,META);if(!b||b.length<65||b[0]!==4||key(b,33)!==mint)return null;
 return strings(b,65);
}
export class NativeIdentityRecovery{
 constructor({market,collector,journal,store=null,now=()=>Date.now(),maxPending=4000}){
  Object.assign(this,{market,collector,journal,store,now,maxPending});this.pending=new Map();this.retry=new Map();
  this.busy=false;this.last=0;this.counters={queued:0,recovered:0,rejected:0,requests:0,errors:0,evicted:0,accountsRequested:0,maxBatch:0,negativeHits:0,poolsRecovered:0,quoteDiscovered:0};
 }
 enqueue(kind,key){
  if(!['mint','pool','quote','quote-discovery'].includes(kind))return;
  try{pk(key)}catch{return}
  const id=kind+':'+key,now=this.now();
  if((this.retry.get(id)||0)>now)return;
  if(this.store?.negative(id)){this.counters.negativeHits++;return}
  const old=this.pending.get(id);
  if(old){old.count++;old.last=now;return}
  if(this.pending.size>=this.maxPending){
   // Preserve frequent and dependency work; do not evict hot targets FIFO.
   let victim=null;
   for(const x of this.pending.values())if(x.kind!=='quote'&&x.kind!=='mint'&&(!victim||x.count<victim.count||x.count===victim.count&&x.last<victim.last))victim=x;
   if(!victim){this.counters.evicted++;return}
   this.pending.delete(victim.id);this.counters.evicted++;
  }
  this.pending.set(id,{id,kind,key,count:1,last:now,first:now});this.counters.queued++;
 }
 async tick(){
  if(this.busy||this.now()-this.last<1000||!this.pending.size)return;
  // Share one RPC scheduler/budget with verification and oracle requests.
  if(!this.collector.connected||!this.collector.canNativeRpc())return;
  this.busy=true;this.last=this.now();
  const now=this.now();
  const score=j=>Math.log2(1+j.count)*10+Math.min(30,(now-j.first)/1000)-Math.min(40,(now-j.last)/1000);
  const order=(a,b)=>score(b)-score(a);
  const all=[...this.pending.values()];
  const jobs=[...all.filter(j=>j.kind==='quote').sort(order),
   ...all.filter(j=>j.kind==='mint').sort(order).slice(0,20),
   ...all.filter(j=>j.kind==='pool').sort(order).slice(0,40),
   ...all.filter(j=>j.kind==='quote-discovery').sort(order).slice(0,5),
   ...all.sort(order)];
  const used=new Set();
  try{
   const addresses=[],plans=[];
   for(const job of jobs){
    if(used.has(job.id))continue;used.add(job.id);
    const cost=job.kind==='mint'?3:1;if(addresses.length+cost>100)continue;
    const keys=job.kind!=='mint'?[job.key]:[job.key,curveOf(job.key),metadataOf(job.key)];
    plans.push({job,keys,offset:addresses.length});addresses.push(...keys);
   }
   if(!addresses.length)return;
   this.counters.accountsRequested+=addresses.length;this.counters.maxBatch=Math.max(this.counters.maxBatch,addresses.length);
   const result=await this.collector.nativeAccounts(addresses);
   if(this.collector.stopped)return;
   if(!result){this.counters.errors++;return;}
   this.counters.requests++;
   for(const {job,keys,offset} of plans){
    this.pending.delete(job.id);
    this.retry.set(job.id,this.now()+60000);
    if(this.retry.size>5000)this.retry.delete(this.retry.keys().next().value);
    const accounts=result.value.slice(offset,offset+keys.length);
    if(job.kind==='quote-discovery'){
     const mint=decodeMint(accounts[0],job.key);
     if(mint){this.store?.putQuote(job.key,{decimals:mint.decimals,supplyRaw:mint.supplyRaw,slot:result.context.slot,priceStatus:'NO_VERIFIED_USD_ROUTE'});this.counters.quoteDiscovered++}
     else this.counters.rejected++;
     this.store?.reject(job.id,'QUOTE_DISCOVERY_CHECKED',mint?86400000:60000);continue;
    }
    if(job.kind==='quote'){
     const mint=decodeMint(accounts[0],job.key);
     if(mint&&this.market.verifyQuote(job.key,mint.decimals))this.counters.verifiedQuotes=(this.counters.verifiedQuotes||0)+1;
     else this.counters.rejected++;
     continue;
    }
    if(job.kind==='pool'){
     const pool=decodePool(accounts[0],job.key);
     if(pool){this.counters.poolsRecovered++;this.journal.append({type:'mi3_pool_identity_recovered',at:this.now(),...pool,accountReadSlot:result.context.slot,coverageComplete:false});this.market.recoverPool(pool,result.context.slot)}
     else {this.counters.rejected++;this.store?.reject(job.id,accounts[0]?'NOT_VERIFIED_CANONICAL_POOL':'POOL_ACCOUNT_MISSING',accounts[0]?86400000:60000);this.market.discardRecovery?.('pool',job.key)}
     continue;
    }
    const mint=decodeMint(accounts[0],job.key),curve=decodeCurve(accounts[1]);
    if(!mint||!curve||mint.decimals!==6||BigInt(curve.supplyRaw)<=0n){this.counters.rejected++;this.store?.reject(job.id,'MINT_OR_CURVE_UNVERIFIED',300000);this.market.discardRecovery?.('mint',job.key);continue}
    const metadata=mint.metadata||decodeMetadata(accounts[2],job.key);
    if(this.market.recoverIdentity({mint:job.key,curve:keys[1],...curve,mintSupplyRaw:mint.supplyRaw,
     metadata,slot:result.context.slot}))this.counters.recovered++;else this.counters.rejected++;
   }
  }catch{this.counters.errors++}
  finally{this.busy=false}
 }
 status(){return {...this.counters,pending:this.pending.size,maxPending:this.maxPending}}
}
