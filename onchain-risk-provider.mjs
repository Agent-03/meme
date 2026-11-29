// DR.2 read-only Solana RPC mint security + largest token ACCOUNT evidence.
// Never infer beneficial wallet ownership, pool exclusions, or sellability.
export const TOKEN_PROGRAM_ID='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const integer=x=>typeof x==='string'&&/^(?:0|[1-9][0-9]{0,39})$/.test(x);
const slotOK=x=>Number.isSafeInteger(x)&&x>0;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const upper=x=>typeof x==='string'?x.trim().slice(0,80):'';
const hasOwn=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
const RISK_EXTENSIONS=new Set([
 'permanentdelegate','transferhook','pausableconfig',
 'nontransferable','defaultaccountstate','confidentialtransfermint',
 'transferfeeconfig'
]);
const REVIEWED_NON_CONTROL_EXTENSIONS=new Set([
 'metadatapointer','tokenmetadata','grouppointer','groupmemberpointer',
 'tokengroup','tokengroupmember','interestbearingconfig'
]);
export function normalizeRpcUrl(value,{allowHttpForTests=false}={}){
 if(!value)return null;
 try{
  const u=new URL(value);
  if(u.username||u.password||u.hash||u.searchParams.has('password'))return null;
  if(u.protocol==='https:')return u.toString();
  if(allowHttpForTests&&u.protocol==='http:'&&
   ['localhost','127.0.0.1','[::1]'].includes(u.hostname))return u.toString();
 }catch{}
 return null;
}
function percentPart(amount,total){
 if(!integer(amount)||!integer(total)||BigInt(total)===0n)return null;
 // Fixed point percentage *100; avoids rounding giant 64-bit supplies into Number.
 const b=BigInt(amount),s=BigInt(total);
 if(b>s)return null;
 return Number(b*10000n/s)/100;
}
export function inspectMintAccount(account,mint,slot){
 const base={status:'UNKNOWN',mint,slot:slotOK(slot)?slot:null,
  tokenProgram:null,mintAuthority:null,freezeAuthority:null,decimals:null,
  extensions:[],extensionReview:'UNKNOWN',flags:[],reason:null};
 if(!mintOK(mint)||!slotOK(slot)){base.reason='INVALID_MINT_OR_RPC_SLOT';return base;}
 if(!account||typeof account!=='object'){base.reason='MINT_ACCOUNT_NOT_FOUND';return base;}
 const owner=account.owner;
 if(owner!==TOKEN_PROGRAM_ID&&owner!==TOKEN_2022_PROGRAM_ID){
  base.reason='MINT_OWNER_PROGRAM_UNRECOGNIZED';return base;
 }
 base.tokenProgram=owner===TOKEN_PROGRAM_ID?'SPL_TOKEN':'TOKEN_2022';
 const parsed=account.data?.parsed;
 const info=parsed?.info;
 if(parsed?.type!=='mint'||!info||!hasOwn(info,'mintAuthority')||
  !hasOwn(info,'freezeAuthority')||
  !(info.mintAuthority===null||typeof info.mintAuthority==='string')||
  !(info.freezeAuthority===null||typeof info.freezeAuthority==='string')||
  !Number.isInteger(info.decimals)||
  info.decimals<0||info.decimals>18){
  base.reason='MINT_PARSER_UNVERIFIED';return base;
 }
 base.status='VERIFIED_MINT_DATA';
 base.mintAuthority=typeof info.mintAuthority==='string'?info.mintAuthority:null;
 base.freezeAuthority=typeof info.freezeAuthority==='string'?info.freezeAuthority:null;
 base.decimals=info.decimals;
 if(base.mintAuthority)base.flags.push('MINT_AUTHORITY_ACTIVE');
 if(base.freezeAuthority)base.flags.push('FREEZE_AUTHORITY_ACTIVE');
 if(owner===TOKEN_PROGRAM_ID){
  base.extensionReview='NOT_APPLICABLE';
 }else{
  const raw=Array.isArray(info.extensions)?info.extensions:
   Array.isArray(parsed.extensions)?parsed.extensions:null;
  if(raw===null){
   base.extensionReview='UNKNOWN';
   base.flags.push('TOKEN_2022_EXTENSIONS_NOT_PARSED');
  }else{
   base.extensions=raw.filter(x=>x&&typeof x.extension==='string')
    .map(x=>upper(x.extension)).slice(0,40);
   base.extensionReview=raw.length===base.extensions.length?'REVIEWED':'UNKNOWN';
   for(const extension of base.extensions){
    if(RISK_EXTENSIONS.has(extension.toLowerCase()))
     base.flags.push('TOKEN_2022_'+extension.replace(/[^a-zA-Z0-9]/g,'_').toUpperCase());
   }
   if(base.extensions.some(x=>!RISK_EXTENSIONS.has(x.toLowerCase())&&
    !REVIEWED_NON_CONTROL_EXTENSIONS.has(x.toLowerCase()))){
    base.extensionReview='UNKNOWN';
    base.flags.push('TOKEN_2022_UNREVIEWED_EXTENSION');
   }
   if(raw.length!==base.extensions.length)
    base.flags.push('TOKEN_2022_EXTENSIONS_PARTIAL');
  }
 }
 base.reason=null;return base;
}
export function inspectTopTokenAccounts({supply,largest,
 supplySlot,largestSlot}={}){
 const report={status:'UNKNOWN',reason:null,slot:null,source:'SOLANA_RPC_LARGEST_TOKEN_ACCOUNTS',
  top1Pct:null,top5Pct:null,top10Pct:null,returnedAccounts:0,
  accountAddresses:[],poolAccountsExcluded:false,beneficialOwnersResolved:false,
  caveat:'These are TOKEN ACCOUNTS, not unique owners. Pools, vaults, custodians and linked wallets are not resolved.'};
 const total=supply?.value?.amount;
 const list=largest?.value;
 if(!slotOK(supplySlot)||!slotOK(largestSlot)){
  report.reason='MISSING_RPC_CONTEXT_SLOT';return report;
 }
 if(Math.abs(supplySlot-largestSlot)>50){
  report.reason='RPC_SNAPSHOTS_NOT_COMPARABLE';return report;
 }
 if(!integer(total)||BigInt(total)===0n||!Array.isArray(list)||!list.length){
  report.reason='SUPPLY_OR_LARGEST_ACCOUNTS_UNAVAILABLE';return report;
 }
 if(list.length>20||list.some(x=>!integer(x?.amount)||!mintOK(x?.address))){
  report.reason='UNVERIFIED_TOKEN_ACCOUNT_AMOUNTS';return report;
 }
 const sorted=[...list].sort((a,b)=>{
  const aa=BigInt(a.amount),bb=BigInt(b.amount);
  return aa===bb?0:aa>bb?-1:1;
 });
 const totalOf=n=>sorted.slice(0,n).reduce((sum,x)=>sum+BigInt(x.amount),0n);
 const pct=n=>percentPart(String(totalOf(n)),total);
 if(pct(sorted.length)===null){
  report.reason='TOKEN_ACCOUNTS_EXCEED_TOTAL_SUPPLY';return report;
 }
 report.status='ACCOUNT_BALANCES_OBSERVED';
 report.slot=Math.min(supplySlot,largestSlot);
 report.top1Pct=pct(1);report.top5Pct=pct(5);report.top10Pct=pct(10);
 report.returnedAccounts=list.length;
 report.accountAddresses=sorted.slice(0,10).map(x=>x.address);
 return report;
}
export class SolanaRugRpcProvider{
 constructor({rpcUrl=null,fetchImpl=fetch,timeoutMs=4500,
  allowHttpForTests=false}={}){
  this.rpcUrl=normalizeRpcUrl(rpcUrl,{allowHttpForTests});
  this.fetchImpl=fetchImpl;
  this.timeoutMs=Math.max(500,Math.min(15000,Number(timeoutMs)||4500));
  this.configured=!!this.rpcUrl;
  this.invalidConfiguredUrl=!!rpcUrl&&!this.rpcUrl;
 }
 async call(method,params){
  if(!this.configured)throw Error(this.invalidConfiguredUrl?
   'RPC_INVALID_ENDPOINT':'RPC_NOT_CONFIGURED');
  if(!['getAccountInfo','getTokenSupply','getTokenLargestAccounts'].includes(method))
   throw Error('UNSUPPORTED_READONLY_RPC_METHOD');
  const controller=new AbortController();
  const handle=setTimeout(()=>controller.abort(),this.timeoutMs);
  try{
   const res=await this.fetchImpl(this.rpcUrl,{
    method:'POST',redirect:'error',signal:controller.signal,
    headers:{'content-type':'application/json','accept':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
   });
   if(!res.ok)throw Error('RPC_HTTP_'+res.status);
   const payload=await res.text();
   if(payload.length>500000)throw Error('RPC_RESPONSE_TOO_LARGE');
   const json=JSON.parse(payload);
   if(json?.error)throw Error('RPC_METHOD_ERROR_'+String(json.error.code??'UNKNOWN'));
   if(json?.jsonrpc!=='2.0'||json.result===undefined)
    throw Error('RPC_INVALID_RESPONSE');
   return json.result;
  }catch(error){
   // Never include the RPC URL (which can contain a private API token)
   // or third-party response body in returned status/error logs.
   if(String(error?.name)==='AbortError')throw Error('RPC_TIMEOUT');
   if(String(error?.message||'').startsWith('RPC_'))throw error;
   throw Error('RPC_TRANSPORT_FAILED');
  }finally{clearTimeout(handle)}
 }
 async scanMint(mint,{now=Date.now()}={}){
  if(!mintOK(mint))throw Error('INVALID_MINT');
  const base={mint,scannedAt:now,source:'SOLANA_RPC_CONFIRMED',
   authority:null,holders:null,partialErrors:[],complete:false};
  let mintRaw;
  try{
   mintRaw=await this.call('getAccountInfo',[mint,
    {encoding:'jsonParsed',commitment:'confirmed'}]);
   base.authority=inspectMintAccount(mintRaw?.value,mint,mintRaw?.context?.slot);
  }catch(error){base.partialErrors.push(String(error.message).slice(0,80))}
  // Do not turn unsupported/missing mint authority into an ALL CLEAR.
  if(base.authority?.status==='UNKNOWN')base.partialErrors.push(
   base.authority.reason||'MINT_PARSER_UNVERIFIED');
  let supply,largest;
  try{supply=await this.call('getTokenSupply',[mint,{commitment:'confirmed'}])}
  catch(error){base.partialErrors.push(String(error.message).slice(0,80))}
  try{largest=await this.call('getTokenLargestAccounts',[mint,{commitment:'confirmed'}])}
  catch(error){base.partialErrors.push(String(error.message).slice(0,80))}
  base.holders=inspectTopTokenAccounts({supply,largest,
   supplySlot:supply?.context?.slot,largestSlot:largest?.context?.slot});
  if(base.holders.status==='UNKNOWN')base.partialErrors.push(
   base.holders.reason||'HOLDER_ACCOUNTS_UNKNOWN');
  base.complete=base.authority?.status==='VERIFIED_MINT_DATA'&&
   base.authority.extensionReview!=='UNKNOWN'&&
   base.holders.status==='ACCOUNT_BALANCES_OBSERVED';
  return base;
 }
}
