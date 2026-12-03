// Research-only ordered token account state. Unknown historical state is
// never treated as zero. No inventory admission or trading decisions.
import {base58Decode,base58Encode} from './native-decoder.mjs';
import {createHash} from 'node:crypto';
const SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',T22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const str=x=>x===null?null:x.toString(),sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0n);
const auth=z=>z.authority!==undefined&&z.multisigAuthority===undefined&&z.signers===undefined?z.authority:z.authority===undefined&&Array.isArray(z.signers)&&z.signers.length===1&&z.signers[0]===z.multisigAuthority?z.multisigAuthority:null;
const trade=e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name);
export function replayAccountState(tx,wallet,decoded,observed,{lifecycleV2=false}={}){
 const m=tx?.meta,msg=tx?.transaction?.message,fail=reason=>({status:'UNRESOLVED',reason,issues:[],accounts:[],events:[],transfers:[],netProfitVerified:false});
 if(!m||m.err!==null||!msg||decoded.rejected||decoded.truncated||decoded.failedInvocation||![msg.accountKeys,msg.instructions,m.innerInstructions,m.preBalances,m.postBalances,m.preTokenBalances,m.postTokenBalances].every(Array.isArray))return fail('INCOMPLETE_INPUT');
 const keys=msg.accountKeys.map(k=>k.pubkey),idx=new Map(keys.map((k,i)=>[k,i]));
 if(!idx.has(wallet)||idx.size!==keys.length||!keys.every(key)||m.preBalances.length!==keys.length||m.postBalances.length!==keys.length||![...m.preBalances,...m.postBalances].every(safe)||!safe(m.fee)||!msg.accountKeys[0].signer)return fail('INVALID_BALANCES');
 const pre=new Map(),post=new Map(),decimals=new Map(),groups=new Map(),nodes=[];
 function remember(mint,d){if(!safe(d)||d>18||decimals.has(mint)&&decimals.get(mint)!==d)return false;decimals.set(mint,d);return true}
 for(const [rows,map] of [[m.preTokenBalances,pre],[m.postTokenBalances,post]])for(const b of rows){const a=keys[b.accountIndex],u=b.uiTokenAmount;if(!a||map.has(a)||!key(b.owner)||!key(b.mint)||![TOKEN,T22].includes(b.programId)||!raw(u?.amount)||!remember(b.mint,u.decimals))return fail('TOKEN_ROW_INVALID');map.set(a,{owner:b.owner,mint:b.mint,program:b.programId,decimals:u.decimals,amount:BigInt(u.amount)})}
 if(!remember(SOL,9))return fail('WSOL_DECIMALS');
 for(const g of m.innerInstructions){if(!safe(g.index)||g.index>=msg.instructions.length||groups.has(g.index)||!Array.isArray(g.instructions))return fail('INNER_GROUP');groups.set(g.index,g.instructions)}
 for(const [outer,ix] of msg.instructions.entries()){
  if(ix.stackHeight!==1)return fail('OUTER_DEPTH');
  const root={ix,order:nodes.length,parent:null,outer,depth:1};nodes.push(root);const stack=[root];
  for(const i of groups.get(outer)??[]){const d=i.stackHeight;if(!Number.isInteger(d)||d<2||d>stack.length+1)return fail('INNER_DEPTH');stack.length=d-1;const n={ix:i,order:nodes.length,parent:stack.at(-1),outer,depth:d};nodes.push(n);stack.push(n)}
 }
 // Parsed legacy SPL batches expose ordered subinstructions, not extra CPIs.
 // Expand only the observed transfer-only form, retaining the real invocation
 // parent and unique logical order. Unsupported batches still fail closed.
 if(lifecycleV2){
  const expanded=[],remap=new Map(),parents=new Set(nodes.map(n=>n.parent).filter(Boolean));
  for(const n of nodes){
   const parts=n.ix.parsed?.info?.instructions;
   const batch=n.ix.programId===TOKEN&&n.ix.parsed?.type==='batch'&&!parents.has(n)&&Array.isArray(parts)&&parts.length>0&&parts.length<=64&&parts.every(x=>x&&['transfer','transferChecked'].includes(x.type)&&x.info&&typeof x.info==='object');
   const mapped={...n,order:expanded.length,parent:n.parent?remap.get(n.parent):null};
   remap.set(n,mapped);
   if(batch){for(const [batchIndex,part] of parts.entries())expanded.push({...mapped,order:expanded.length,batchIndex,batchOriginalOrder:n.order,ix:{...n.ix,parsed:part}})}
   else expanded.push(mapped);
  }
  nodes.splice(0,nodes.length,...expanded);
 }
 for(const n of nodes){const z=n.ix.parsed?.info,t=n.ix.parsed?.type;if([TOKEN,T22].includes(n.ix.programId)&&['transferChecked','transferCheckedWithFee','mintToChecked','burnChecked'].includes(t)&&key(z?.mint)&&!remember(z.mint,z.tokenAmount?.decimals))return fail('CHECKED_DECIMAL_CONFLICT')}
 const lam=new Map(keys.map((a,i)=>[a,BigInt(m.preBalances[i])])),states=new Map(),funded=new Map(),immutable=new Set(),issues=[],transfers=[],native=[],operations=[],bad=new Set(),touched=new Set(),ownerChanged=new Set();
 const allocations=new Map(),reused=new Set(),retired=[];
 let globalUnknown=false;
 lam.set(keys[0],lam.get(keys[0])-BigInt(m.fee));if(lam.get(keys[0])<0n)return fail('PAYER_INSOLVENT');
 const mark=(n,reason,accounts=[])=>{const a=[...new Set(accounts.filter(k=>idx.has(k)))];issues.push({order:n?.order??null,program:n?.ix?.programId??null,type:n?.ix?.parsed?.type??null,reason,accounts:a});if(!a.length)globalUnknown=true;for(const k of a)bad.add(k)};
 const record=(n,type,account,extra={})=>operations.push({order:n.order,type,account,...extra});
 const move=(n,source,destination,value,type)=>{
  if(!idx.has(source)||!idx.has(destination)||source===destination||value<0n||lam.get(source)<value){mark(n,'NATIVE_MOVEMENT_UNPROVEN',[source,destination]);return false}
  lam.set(source,lam.get(source)-value);lam.set(destination,lam.get(destination)+value);native.push({order:n.order,parentOrder:n.parent?.order??null,source,destination,lamports:String(value),type});return true
 };
 for(const [a,b] of pre){const reserve=b.mint===SOL?lam.get(a)-b.amount:null;if(reserve!==null&&reserve<0n)return fail('NEGATIVE_NATIVE_RESERVE');states.set(a,{...b,initialOwner:b.owner,initialAmount:b.amount,active:true,opened:null,closed:null,reserve,closeAuthority:null,history:[],ownerHistory:[b.owner]})}
 const snapshot=(a)=>{const b=states.get(a);return b?{owner:b.owner,mint:b.mint,program:b.program,amount:str(b.amount),active:b.active,reserve:str(b.reserve),lamports:str(lam.get(a))}:null};
 const seeded=(z,a)=>{try{return key(z.base)&&typeof z.seed==='string'&&Buffer.byteLength(z.seed)<=32&&base58Encode(createHash('sha256').update(base58Decode(z.base)).update(Buffer.from(z.seed)).update(base58Decode(z.owner)).digest())===a}catch{return false}};
 for(const n of nodes){
  const i=n.ix,z=i.parsed?.info??{},t=i.parsed?.type,refs=[...Object.values(z).flatMap(v=>Array.isArray(v)?v:typeof v==='string'?[v]:[]),...(i.accounts??[])].filter(a=>idx.has(a));
  if(i.programId===SYS){
   if(lifecycleV2&&t==='allocate'){
    const a=z.account;
    if(!idx.has(a)||msg.accountKeys[idx.get(a)].writable!==true||states.has(a)||funded.has(a)||allocations.has(a)||m.preBalances[idx.get(a)]!==0||lam.get(a)<=0n||!safe(z.space)||z.space<165){mark(n,'TOKEN_ACCOUNT_ALLOCATION_UNPROVEN',refs);continue}
    allocations.set(a,{space:z.space,order:n.order,parentOrder:n.parent?.order??null,outer:n.outer});record(n,t,a,{space:z.space});continue
   }
   if(lifecycleV2&&t==='assign'&&[TOKEN,T22].includes(z.owner)){
    const a=z.account,f=allocations.get(a);
    if(!f||f.outer!==n.outer||f.parentOrder!==(n.parent?.order??null)||f.order!==n.order-1||states.has(a)||funded.has(a)||lam.get(a)<=0n){mark(n,'TOKEN_ACCOUNT_ASSIGNMENT_UNPROVEN',refs);continue}
    allocations.delete(a);funded.set(a,{program:z.owner,space:f.space,order:n.order});record(n,t,a,{program:z.owner});continue
   }
   if(t==='transfer'&&safe(z.lamports)){if(z.source===z.destination&&z.lamports===0)continue;move(n,z.source,z.destination,BigInt(z.lamports),'SYSTEM_TRANSFER');continue}
   if(['createAccount','createAccountWithSeed','allocateWithSeed'].includes(t)&&[TOKEN,T22].includes(z.owner)){
    const allocate=t==='allocateWithSeed',a=allocate?z.account:z.newAccount;
    const prior=states.get(a),canRecreate=lifecycleV2&&prior&&!prior.active&&prior.closed!==null&&!bad.has(a)&&lam.get(a)===0n&&t!=='allocateWithSeed';
    if(canRecreate){retired.push({account:a,mint:prior.mint,owner:prior.owner,opened:prior.opened,closed:prior.closed,reserveLamports:str(prior.reserve)});reused.add(a);states.delete(a);funded.delete(a);immutable.delete(a)}
    if(!idx.has(a)||states.has(a)||funded.has(a)||!canRecreate&&m.preBalances[idx.get(a)]!==0||!safe(z.space)||z.space<165||t!=='createAccount'&&!seeded(z,a)||allocate&&lam.get(a)<=0n||!allocate&&(!safe(z.lamports)||z.lamports<=0||lam.get(a)!==0n)){
     mark(n,'TOKEN_ACCOUNT_ALLOCATION_UNPROVEN',refs);continue}
    if(!allocate&&!move(n,z.source,a,BigInt(z.lamports),'TOKEN_ACCOUNT_FUNDING'))continue;
    funded.set(a,{program:z.owner,space:z.space,order:n.order});record(n,t,a,{fundingLamports:str(lam.get(a)),program:z.owner});continue
   }
   // Non-token account creation can still move native funds, but owner
   // program semantics are not inferred.
   if(['createAccount','createAccountWithSeed'].includes(t)&&safe(z.lamports)&&idx.has(z.newAccount)&&idx.has(z.source)&&lam.get(z.newAccount)===0n&&(t==='createAccount'||seeded(z,z.newAccount))){move(n,z.source,z.newAccount,BigInt(z.lamports),'OTHER_ACCOUNT_FUNDING');continue}
   if(t==='advanceNonce'&&n.order===0)continue;
   mark(n,'SYSTEM_OPERATION_UNSUPPORTED',refs);continue
  }
  if(![TOKEN,T22].includes(i.programId))continue;
  const a=z.account,b=states.get(a);
  if(t==='getAccountDataSize'){record(n,t,z.mint??null);continue}
  if(t==='initializeImmutableOwner'){
   if(!funded.has(a)||funded.get(a).program!==i.programId||states.has(a)){mark(n,'IMMUTABLE_OWNER_INIT_UNPROVEN',refs);continue}
   immutable.add(a);record(n,t,a);continue
  }
  if(['initializeAccount','initializeAccount2','initializeAccount3'].includes(t)){
   const f=funded.get(a),d=decimals.get(z.mint),end=post.get(a);
   if(!f||f.program!==i.programId||states.has(a)||!key(z.owner)||!idx.has(z.mint)||d===undefined||lam.get(a)<=0n){mark(n,'TOKEN_INITIALIZATION_UNPROVEN',refs);continue}
   // Persistent WSOL reserve is anchored by the observed post row and
   // lamports, never a guessed rent schedule for a transient account.
   const reserve=z.mint===SOL&&end?.mint===SOL&&end.program===i.programId?BigInt(m.postBalances[idx.get(a)])-end.amount:null;
   if(reserve!==null&&(reserve<0n||lam.get(a)<reserve)){mark(n,'WSOL_RESERVE_CONFLICT',refs);continue}
   const amount=z.mint===SOL?(reserve===null?null:lam.get(a)-reserve):0n;
   states.set(a,{owner:z.owner,mint:z.mint,program:i.programId,decimals:d,initialOwner:null,initialAmount:0n,amount,active:true,opened:n.order,closed:null,reserve,closeAuthority:null,history:[],ownerHistory:[z.owner]});touched.add(a);record(n,t,a,{state:snapshot(a),immutableOwner:immutable.has(a)});continue
  }
  if(t==='syncNative'){
   if(lifecycleV2&&b?.active&&b.program===i.programId&&b.mint===SOL&&b.reserve===null){
    const before=snapshot(a);b.amount=null;touched.add(a);record(n,t,a,{before,after:snapshot(a),reserveUnverified:true});continue
   }
   if(!b?.active||b.program!==i.programId||b.mint!==SOL||b.reserve===null||lam.get(a)<b.reserve){mark(n,'WSOL_SYNC_RESERVE_UNPROVEN',refs);continue}
   const before=snapshot(a);b.amount=lam.get(a)-b.reserve;touched.add(a);record(n,t,a,{before,after:snapshot(a)});continue
  }
  if(t==='setAuthority'){
   const authority=auth(z),account=z.account??z.mint,x=states.get(account);
   if(!x?.active||x.program!==i.programId||!key(authority)||!idx.has(authority)){mark(n,'AUTHORITY_CHANGE_UNPROVEN',refs);continue}
   const before=snapshot(account),kind=z.authorityType;
   if(['accountOwner','AccountOwner'].includes(kind)&&authority===x.owner&&key(z.newAuthority)&&!immutable.has(account)){x.owner=z.newAuthority;x.ownerHistory.push(x.owner);ownerChanged.add(account)}
   else if(['closeAccount','CloseAccount'].includes(kind)&&authority===(x.closeAuthority??x.owner)&&(z.newAuthority===null||key(z.newAuthority)))x.closeAuthority=z.newAuthority;
   else{mark(n,'AUTHORITY_CHANGE_UNSUPPORTED',refs);continue}
   touched.add(account);record(n,t,account,{authorityType:kind,before,after:snapshot(account),closeAuthority:x.closeAuthority});continue
  }
  if(t==='closeAccount'){
   const authority=auth(z)??(z.authority===undefined&&z.multisigAuthority===undefined?z.owner:null);
   if(!b?.active||b.program!==i.programId||authority!==(b.closeAuthority??b.owner)||!idx.has(z.destination)||b.mint!==SOL&&b.amount!==0n||lam.get(a)<0n||bad.has(a)){mark(n,'TOKEN_CLOSURE_UNPROVEN',refs);continue}
   const before=snapshot(a),refund=lam.get(a);if(!move(n,a,z.destination,refund,'TOKEN_ACCOUNT_CLOSE'))continue;
   b.active=false;b.closed=n.order;b.amount=0n;touched.add(a);record(n,t,a,{before,destination:z.destination,refundLamports:String(refund),reserveVerified:b.mint!==SOL||b.reserve!==null});continue
  }
  if(['mintTo','mintToChecked','burn','burnChecked'].includes(t)){
   const minting=t.startsWith('mintTo'),account=z.account??z.destination,x=states.get(account),amount=t.endsWith('Checked')?z.tokenAmount?.amount:z.amount,authority=auth(z)??(z.authority===undefined&&z.multisigAuthority===undefined?z.mintAuthority??z.owner:null);
   if(!x?.active||x.program!==i.programId||x.mint!==z.mint||x.mint===SOL||!raw(amount)||!key(authority)||!idx.has(authority)||!minting&&authority!==x.owner||x.amount===null||!minting&&x.amount<BigInt(amount)){mark(n,'MINT_BURN_UNPROVEN',refs);continue}
   const before=snapshot(account);x.amount+=(minting?1n:-1n)*BigInt(amount);touched.add(account);record(n,t,account,{before,after:snapshot(account),supplyChangeRaw:(minting?BigInt(amount):-BigInt(amount)).toString()});continue
  }
  if(!['transfer','transferChecked','transferCheckedWithFee'].includes(t)){mark(n,'TOKEN_OPERATION_UNSUPPORTED',refs);continue}
  const x=states.get(z.source),y=states.get(z.destination),checked=t!=='transfer',explicit=t==='transferCheckedWithFee',amount=checked?z.tokenAmount?.amount:z.amount,fee=explicit?z.feeAmount?.amount:'0',authority=auth(z);
  if(!x?.active||!y?.active||x===y||x.mint!==y.mint||x.program!==i.programId||y.program!==i.programId||x.decimals!==y.decimals||!raw(amount)||!raw(fee)||BigInt(fee)>BigInt(amount)||checked&&(z.mint!==x.mint||z.tokenAmount.decimals!==x.decimals)||explicit&&(i.programId!==T22||z.feeAmount.decimals!==x.decimals)||!key(authority)||!idx.has(authority)||x.amount!==null&&x.amount<BigInt(amount)){mark(n,'TOKEN_TRANSFER_UNPROVEN',refs);continue}
  const debit=BigInt(amount),credit=debit-BigInt(fee),beforeSource=snapshot(z.source),beforeDestination=snapshot(z.destination);
  if(x.mint===SOL&&(i.programId!==TOKEN||fee!=='0'||!move(n,z.source,z.destination,debit,'WSOL_TOKEN_TRANSFER'))){mark(n,'WSOL_TRANSFER_UNPROVEN',refs);continue}
  if(x.amount!==null)x.amount-=debit;if(y.amount!==null)y.amount+=credit;
  touched.add(z.source);touched.add(z.destination);
  transfers.push({order:n.order,...(lifecycleV2&&n.batchIndex!==undefined?{batchIndex:n.batchIndex,batchOriginalOrder:n.batchOriginalOrder}:{}),parentOrder:n.parent?.order??null,outer:n.outer,source:z.source,destination:z.destination,sourceOwner:x.owner,destinationOwner:y.owner,authority,mint:x.mint,program:i.programId,decimals:x.decimals,debitRaw:amount,creditRaw:credit.toString(),explicitFeeRaw:fee,encoding:t,beforeSource,beforeDestination,afterSource:snapshot(z.source),afterDestination:snapshot(z.destination),quantityAnchored:x.amount!==null&&y.amount!==null});
 }
 if(lifecycleV2)for(const a of allocations.keys())mark(null,'UNASSIGNED_TOKEN_ALLOCATION',[a]);
 const accounts=[];
 for(const [a,x] of states){const end=post.get(a),endpoint=x.active?!!end&&end.owner===x.owner&&end.mint===x.mint&&end.program===x.program&&end.decimals===x.decimals&&x.amount!==null&&end.amount===x.amount:!end&&m.postBalances[idx.get(a)]===0;
  const lamportExact=lam.get(a)===BigInt(m.postBalances[idx.get(a)]);
  const exact=endpoint&&lamportExact&&!bad.has(a)&&!globalUnknown&&!reused.has(a)&&!(x.mint===SOL&&x.reserve===null);
  const shortfall=end&&x.amount!==null&&x.amount>end.amount?(x.amount-end.amount).toString():null;
  accounts.push({account:a,mint:x.mint,program:x.program,decimals:x.decimals,initialOwner:x.initialOwner,finalOwner:x.active?x.owner:null,ownerHistory:x.ownerHistory,initialRaw:str(x.initialAmount),replayedRaw:str(x.amount),observedFinalRaw:end?str(end.amount):null,opened:x.opened,closed:x.closed,reserveLamports:str(x.reserve),endpointReconciled:endpoint,lamportReconciled:lamportExact,exact,unexplainedShortfallRaw:shortfall,implicitFeeVerified:false});
 }
 for(const [a,b] of post)if(!states.has(a)){mark(null,'POST_TOKEN_ACCOUNT_UNRECONSTRUCTED',[a]);accounts.push({account:a,mint:b.mint,finalOwner:b.owner,observedFinalRaw:str(b.amount),exact:false})}
 const byAccount=new Map(accounts.map(a=>[a.account,a])),exact=a=>byAccount.get(a)?.exact===true;
 const owned=accounts.filter(a=>a.initialOwner===wallet||a.finalOwner===wallet||a.ownerHistory?.includes(wallet)),ownedKeys=new Set(owned.map(a=>a.account)),ownedLegs=transfers.filter(l=>l.sourceOwner===wallet||l.destinationOwner===wallet);
 const ownedExact=owned.length>0&&owned.every(a=>a.exact)&&ownedLegs.every(l=>l.quantityAnchored&&exact(l.source)&&exact(l.destination)&&(!ownedKeys.has(l.source)||l.sourceOwner===wallet&&l.authority===wallet))&&!issues.some(i=>i.accounts.includes(wallet)||!i.accounts.length)&&!owned.some(a=>ownerChanged.has(a.account));
 const events=[],all=decoded.events.filter(trade);
 for(const [eventIndex,e] of all.entries()){
  const f=e.fields,program=e.program==='pumpswap'?AMM:PUMP,buy=e.program==='pumpswap'?e.name==='BuyEvent':f.is_buy===true,side=buy?'buy':'sell',canon=observed.filter(o=>o.wallet===f.user&&o.program===e.program&&o.payload===e.payload&&o.side===side),row={eventIndex,user:f.user,program:e.program,side,canonicalEventKeys:canon.map(o=>o.eventKey),status:'UNRESOLVED',networkFeeAllocated:false};
  const c=nodes.filter(n=>n.ix.programId===program&&n.parent?.ix.programId===program&&typeof n.ix.data==='string'&&base58Decode(n.ix.data)?.toString('hex')==='e445a52e51cb9a1d'+e.payload);
  if(c.length!==1||all.filter(x=>x.program===e.program&&x.payload===e.payload).length!==1){row.reason='EVENT_CPI_AMBIGUOUS';events.push(row);continue}
  const v=c[0].parent,ls=transfers.filter(l=>l.parentOrder===v.order&&l.order<c[0].order),bound=l=>l.quantityAnchored&&exact(l.source)&&exact(l.destination);
  row.venueOrder=v.order;row.eventOrder=c[0].order;
  const base=e.program==='pumpswap'?(buy?f.base_amount_out:f.base_amount_in):f.token_amount,quote=e.program==='pumpswap'?(buy?f.quote_amount_in:f.quote_amount_out):f.sol_amount;
  if(!raw(base)||!raw(quote)||BigInt(base)<=0n||!v.ix.accounts?.includes(f.user)||f.user===wallet&&(canon.length!==1||canon[0].baseRaw!==base||canon[0].quoteRaw!==quote||canon[0].quoteSymbol!=='SOL')){row.reason='CANONICAL_EVENT_OR_QUANTITY';events.push(row);continue}
  if(e.program==='pumpfun'){
   const bl=ls.filter(l=>l.mint===f.mint&&(buy?l.destinationOwner===f.user:l.sourceOwner===f.user)),nl=native.filter(l=>l.parentOrder===v.order&&l.order<c[0].order&&l.type==='SYSTEM_TRANSFER'&&(buy?l.source===f.user:l.destination===f.user));
   const bd=sum(bl,l=>BigInt(buy?l.creditRaw:l.debitRaw));row.baseEventRaw=base;row.baseTransferRaw=bd.toString();
   if(!raw(f.fee)||!raw(f.creator_fee)||f.quote_transfer_fee!=='0'||f.block0_fee!=='0'||bl.length!==1||!bl.every(bound)||bl.some(l=>!v.ix.accounts.includes(l.source)||!v.ix.accounts.includes(l.destination)||l.sourceOwner===l.destinationOwner||!buy&&l.authority!==f.user)||bd!==BigInt(base)||canon.some(o=>o.mint!==f.mint)||!['buy','buy_exact_quote_in','sell'].includes(f.ix_name)){row.reason='PUMPFUN_BASE_OR_FEE_PROOF';events.push(row);continue}
   const q=BigInt(quote)+(buy?1n:-1n)*(BigInt(f.fee)+BigInt(f.creator_fee));row.expectedNativeQuoteRaw=q.toString();row.observedNativeTransferRaw=sum(nl,l=>BigInt(l.lamports)).toString();
   if(q<=0n||!nl.length||sum(nl,l=>BigInt(l.lamports))!==q||nl.some(l=>!v.ix.accounts.includes(buy?l.destination:l.source))||!idx.has(f.user)||lam.get(f.user)!==BigInt(m.postBalances[idx.get(f.user)])||bad.has(f.user)||nl.some(l=>[l.source,l.destination].some(a=>lam.get(a)!==BigInt(m.postBalances[idx.get(a)])||bad.has(a)))){row.reason='PUMPFUN_NATIVE_SETTLEMENT_UNPROVEN';events.push(row);continue}
   row.status='EXACT_LIFECYCLE_EVENT_LEG';row.reason=null;row.venueQuoteRaw=q.toString();events.push(row);continue
  }
  const b=f.user_base_token_account,q=f.user_quote_token_account,bl=ls.filter(l=>l.source===b||l.destination===b),ql=ls.filter(l=>l.source===q||l.destination===q),u=buy?f.user_quote_amount_in:f.user_quote_amount_out;
  if(![u,f.lp_fee,f.protocol_fee,f.coin_creator_fee].every(raw)||f.cashback!=='0'||!bl.length||!ql.length){row.reason='AMM_ACCOUNT_OR_FEE_PROOF';events.push(row);continue}
  const fees=BigInt(f.lp_fee)+BigInt(f.protocol_fee)+BigInt(f.coin_creator_fee),gross=BigInt(quote),user=BigInt(u);
  const cost=buy&&f.ix_name==='buy_exact_quote_in_v2'&&gross===user+fees?gross:buy&&f.ix_name==='buy_v2'&&user===gross+fees?user:!buy&&user===gross-fees?user:null;
  const bLeg=bl[0],mint=bLeg.mint,bd=sum(bl,l=>BigInt(buy?l.creditRaw:l.debitRaw)),qd=sum(ql,l=>BigInt(buy?l.debitRaw:l.creditRaw));
  row.baseEventRaw=base;row.baseTransferRaw=bd.toString();row.observedQuoteRaw=qd.toString();
  if(cost===null||cost<=0n||!v.ix.accounts.includes(b)||!v.ix.accounts.includes(q)||!v.ix.accounts.includes(f.pool)||bl.length!==1||mint===SOL||canon.some(o=>o.mint!==mint)||!bl.concat(ql).every(bound)||bl.some(l=>buy?l.destination!==b||l.destinationOwner!==f.user||l.sourceOwner!==f.pool||l.authority!==f.pool:l.source!==b||l.sourceOwner!==f.user||l.destinationOwner!==f.pool||l.authority!==f.user)||ql.some(l=>l.mint!==SOL||(buy?l.source!==q||l.sourceOwner!==f.user||l.authority!==f.user:l.destination!==q||l.destinationOwner!==f.user||l.sourceOwner!==f.pool||l.authority!==f.pool))||bd!==BigInt(base)||qd!==cost){row.reason='AMM_LIFECYCLE_TRANSFER_PROOF';events.push(row);continue}
  row.status='EXACT_LIFECYCLE_EVENT_LEG';row.reason=null;row.venueQuoteRaw=cost.toString();events.push(row);
 }
 const assetMap=new Map();
 for(const a of owned){const v=assetMap.get(a.mint)??{mint:a.mint,decimals:a.decimals,delta:0n,exact:true};if(a.exact&&!ownerChanged.has(a.account)){v.delta+=(a.finalOwner===wallet?BigInt(a.observedFinalRaw):0n)-(a.initialOwner===wallet?BigInt(a.initialRaw):0n)}else v.exact=false;assetMap.set(a.mint,v)}
 const assets=[...assetMap.values()].map(v=>({mint:v.mint,decimals:v.decimals,deltaRaw:v.exact?str(v.delta):null,exact:v.exact}));
 const lamportMismatches=keys.filter(a=>lam.get(a)!==BigInt(m.postBalances[idx.get(a)])).map(a=>({account:a,predicted:str(lam.get(a)),observed:String(m.postBalances[idx.get(a)]),difference:(BigInt(m.postBalances[idx.get(a)])-lam.get(a)).toString()}));
 const exactEvents=events.filter(e=>e.user===wallet&&e.status==='EXACT_LIFECYCLE_EVENT_LEG');
 const exactCanonical=exactEvents.flatMap(e=>e.canonicalEventKeys),canonicalExact=exactCanonical.length===observed.length&&new Set(exactCanonical).size===exactCanonical.length&&observed.every(o=>exactCanonical.includes(o.eventKey));
 const explicitFees=transfers.filter(l=>l.encoding==='transferCheckedWithFee'&&l.quantityAnchored&&exact(l.source)&&exact(l.destination));
 // A lifecycle-supported cycle must be composed solely of observed,
 // ordered exchange legs. Rent flows are internal only when their endpoints
 // are both proven to belong to the participant throughout this replay.
 const signed=msg.accountKeys[idx.get(wallet)].signer===true,payer=keys[0]===wallet;
 const ownAddresses=new Set([wallet,...ownedKeys]);
 const tokenFlat=owned.filter(a=>a.mint!==SOL).every(a=>a.exact&&BigInt(a.initialRaw??'0')===BigInt(a.observedFinalRaw??'0'));
 const allTokenFlat=owned.every(a=>a.exact&&BigInt(a.initialRaw??'0')===BigInt(a.observedFinalRaw??'0'));
 const ownLamports=sum([...ownAddresses],a=>BigInt(m.postBalances[idx.get(a)])-BigInt(m.preBalances[idx.get(a)]));
 const changedSupply=operations.some(o=>ownedKeys.has(o.account)&&o.supplyChangeRaw!==undefined);
 const transactionConserved=sum(keys,a=>BigInt(m.postBalances[idx.get(a)])-BigInt(m.preBalances[idx.get(a)]))===-BigInt(m.fee);
 const byVenue=new Map();
 for(const l of ownedLegs)if(l.parentOrder!==null){const a=byVenue.get(l.parentOrder)??[];a.push(l);byVenue.set(l.parentOrder,a)}
 const exchanges=[];
 for(const [order,ls] of byVenue){
  const n=nodes[order],out=ls.filter(l=>l.sourceOwner===wallet&&l.destinationOwner!==wallet),inc=ls.filter(l=>l.destinationOwner===wallet&&l.sourceOwner!==wallet);
  if([TOKEN,T22,SYS].includes(n.ix.programId)||!out.length||!inc.length||out.length+inc.length!==ls.length||new Set(out.map(l=>l.source)).size!==1||new Set(inc.map(l=>l.destination)).size!==1||out[0].mint===inc[0].mint||ls.some(l=>!l.quantityAnchored||!exact(l.source)||!exact(l.destination))||out.some(l=>l.authority!==wallet))continue;
  exchanges.push({order,program:n.ix.programId,inputAccount:out[0].source,inputMint:out[0].mint,inputRaw:sum(out,l=>BigInt(l.debitRaw)).toString(),outputAccount:inc[0].destination,outputMint:inc[0].mint,outputRaw:sum(inc,l=>BigInt(l.creditRaw)).toString(),transferOrders:ls.map(l=>l.order)});
 }
 exchanges.sort((a,b)=>a.order-b.order);
 const covered=new Set(exchanges.flatMap(x=>x.transferOrders)),allTransfersCovered=ownedLegs.length>0&&ownedLegs.every(l=>covered.has(l.order));
 const chain=exchanges.length>=2&&exchanges.every((x,i)=>i===0||exchanges[i-1].outputAccount===x.inputAccount&&exchanges[i-1].outputRaw===x.inputRaw&&Math.max(...exchanges[i-1].transferOrders)<x.order);
 const first=exchanges[0],last=exchanges.at(-1);
 const rentMoves=native.filter(l=>ownAddresses.has(l.source)||ownAddresses.has(l.destination)).filter(l=>l.type!=='WSOL_TOKEN_TRANSFER');
 const external=rentMoves.filter(l=>l.type==='SYSTEM_TRANSFER'&&l.source===wallet&&!ownAddresses.has(l.destination)&&!states.has(l.destination));
 const externalOut=sum(external,l=>BigInt(l.lamports));
 const nativeScope=rentMoves.every(l=>external.includes(l)||l.type==='TOKEN_ACCOUNT_FUNDING'&&l.source===wallet&&ownedKeys.has(l.destination)||l.type==='TOKEN_ACCOUNT_CLOSE'&&ownedKeys.has(l.source)&&l.destination===wallet);
 const closed=!!(signed&&payer&&ownedExact&&canonicalExact&&observed.length>0&&exactEvents.every(e=>exchanges.some(g=>g.order===e.venueOrder))&&tokenFlat&&!changedSupply&&transactionConserved&&!lamportMismatches.length&&nativeScope&&chain&&allTransfersCovered&&first.inputMint===SOL&&last.outputMint===SOL&&first.inputAccount===last.outputAccount&&pre.get(first.inputAccount)?.owner===wallet&&post.get(last.outputAccount)?.owner===wallet&&ownLamports===BigInt(last.outputRaw)-BigInt(first.inputRaw)-BigInt(m.fee)-externalOut);
 const cycle={status:closed?'EXACT_STATE_SOL_CYCLE':'UNRESOLVED',exchanges,chain,allTransfersCovered,nativeScope,transactionConserved,networkFeeLamports:payer?String(m.fee):null,externalOutflowLamports:externalOut.toString(),...(closed?{transactionNetLamports:ownLamports.toString(),positive:ownLamports>0n}:{}),strategyEdgeVerified:false,netProfitVerified:false};
 const intermediary={status:!signed&&!payer&&ownedExact&&canonicalExact&&observed.length>0&&allTokenFlat&&ownLamports===0n&&!changedSupply&&transactionConserved&&!lamportMismatches.length&&ownedLegs.length>0?'STATE_RECONCILED_FLAT_INTERMEDIARY':'UNRESOLVED',beneficialOwnershipVerified:false,routePriceVerified:false,netProfitVerified:false};
 return {...(lifecycleV2?{lifecycleVersion:2,retiredAccountGenerations:retired,reusedAccounts:[...reused],unanchoredNativeReserveAccounts:accounts.filter(a=>a.mint===SOL&&a.reserveLamports===null).map(a=>a.account),unassignedAllocations:[...allocations.keys()]}:{}),cycle,intermediary,status:ownedExact?'OWNED_STATE_RECONCILED':'PARTIAL',ownedExact,canonicalExact,ownedAccounts:owned.length,accounts,operations,transfers,native,issues,events,assets,explicitFees,lamportMismatches,allLamportsReconciled:!lamportMismatches.length,accountOwnerChanges:[...ownerChanged],historicalMintFeeScheduleVerified:false,netProfitVerified:false,inventoryAdmission:false};
}
