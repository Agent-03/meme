// DISC.3: historical evidence is separate from live signals and receipts.
import {decodeTransactionEvents,base58Decode,base58Encode} from './native-decoder.mjs';
import {createHash} from 'node:crypto';
import {reconcileTransaction} from './wallet-reconcile.mjs';
import {inspectAmmWsol} from './wallet-amm-wsol-research.mjs';
import {executionRoles,inspectMediatedSwap} from './wallet-history-mediated.mjs';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const SYSTEM='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const COMPUTE='ComputeBudget111111111111111111111111111111',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const signed=x=>typeof x==='string'&&/^-?\d+$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
export const HISTORY_VERSION='MI4C-HISTORY-3';
// Only persistent non-native token accounts with explicit funding, allocation,
// initialization and end-state ownership proof. Transient seeded WSOL is
// intentionally not admitted by this rule.
function seededAccountSetup(ix,m,keys,wallet,swapIndex,owned){
 const accepted=new Map();
 if(!Array.isArray(m.innerInstructions))return accepted;
 const noInner=j=>m.innerInstructions.every(g=>g.index!==j||Array.isArray(g.instructions)&&g.instructions.length===0);
 for(let j=0;j<swapIndex-1;j++){
  const i=ix[j],p=i.parsed,info=p?.info;
  if(i.programId!==SYSTEM||!['allocateWithSeed','createAccountWithSeed'].includes(p?.type)||info?.base!==wallet||![TOKEN,TOKEN22].includes(info?.owner)||typeof info.seed!=='string'||Buffer.byteLength(info.seed)>32||!safe(info.space)||info.space<165||!noInner(j))continue;
  const allocate=p.type==='allocateWithSeed',address=allocate?info.account:info.newAccount;
  if(!key(address)||!owned.has(address)||address===wallet)continue;
  let derived;
  try{derived=base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(info.seed)).update(base58Decode(info.owner)).digest())}catch{continue}
  if(derived!==address)continue;
  const n=keys.indexOf(address),next=ix[j+1],init=next?.parsed?.info;
  if(n<0||m.preBalances[n]!==0||!safe(m.postBalances[n])||m.postBalances[n]===0||m.preTokenBalances.some(b=>b.accountIndex===n)||next?.programId!==info.owner||next.parsed?.type!=='initializeAccount3'||init?.account!==address||init.owner!==wallet||!key(init.mint)||init.mint===SOL||!noInner(j+1))continue;
  const post=m.postTokenBalances.filter(b=>b.accountIndex===n);
  if(post.length!==1||post[0].owner!==wallet||post[0].mint!==init.mint||post[0].programId!==info.owner)continue;
  let funding;
  if(allocate){
   const f=ix[j-1],v=f?.parsed?.info;
   if(j<1||f?.programId!==SYSTEM||f.parsed?.type!=='transfer'||v?.source!==wallet||v.destination!==address||!noInner(j-1))continue;
   funding=v.lamports;
  }else{
   if(info.source!==wallet)continue;
   funding=info.lamports;
  }
  if(!safe(funding)||funding!==m.postBalances[n])continue;
  // No other outer instruction may explicitly operate on the new account,
  // apart from the proven setup and the isolated swap.
  const allowed=new Set([j,j+1,swapIndex,...(allocate?[j-1]:[])]);
  if(ix.some((v,k)=>!allowed.has(k)&&(v.accounts?.includes(address)||Object.values(v.parsed?.info??{}).includes(address))))continue;
  if(m.innerInstructions.some(g=>g.index!==swapIndex&&g.instructions.some(v=>v.accounts?.includes(address)||Object.values(v.parsed?.info??{}).includes(address))))continue;
  accepted.set(j,{type:'SEEDED_OWNED_TOKEN_ACCOUNT_FUNDING_INTERNAL',account:address,lamports:String(funding)});
  accepted.set(j+1,{type:'SEEDED_OWNED_TOKEN_ACCOUNT_INITIALIZATION',account:address});
 }
 return accepted;
}

// Only exact source-decoded, accountless Lighthouse slot upper bounds.
// Published source layout is not deployed executable verification.
export function lighthouseSlotGuard(tx,index){
 const m=tx?.meta,ix=tx?.transaction?.message?.instructions?.[index];
 if(m?.err!==null||!Number.isSafeInteger(tx.slot)||tx.slot<0||ix?.programId!=='L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'||ix.stackHeight!==1||!Array.isArray(ix.accounts)||ix.accounts.length!==0||ix.parsed!==undefined||typeof ix.data!=='string'||!Array.isArray(m.innerInstructions)||m.innerInstructions.some(g=>g.index===index&&(!Array.isArray(g.instructions)||g.instructions.length>0)))return null;
 const b=base58Decode(ix.data);
 // Borsh: AssertSysvarClock(15), Silent(0), Slot(0), u64 LE, <=(5).
 if(!b||b.length!==12||b[0]!==15||b[1]!==0||b[2]!==0||b[11]!==5)return null;
 const max=b.readBigUInt64LE(3);
 if(BigInt(tx.slot)>max)return null;
 return {type:'LIGHTHOUSE_ACCOUNTLESS_SLOT_UPPER_BOUND',maximumSlot:max.toString(),observedSlot:tx.slot,instructionIndex:index,deployedBinaryVerified:false};
}

// Source-layout-bound AssertAccountData, silent, CompactU64 offset 64,
// U64 comparison. Only pre-swap bounds on the same existing owned base
// token account; previous instructions must not change that account.
export function lighthouseTokenAmountGuard(tx,index,{wallet,mint,account,swapIndex}){
 const m=tx?.meta,msg=tx?.transaction?.message,ix=msg?.instructions?.[index];
 if(m?.err!==null||!Number.isInteger(index)||index<0||index>=swapIndex||msg.instructions[swapIndex]?.programId!==PUMP||ix?.programId!=='L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'||ix.stackHeight!==1||ix.parsed!==undefined||!Array.isArray(ix.accounts)||ix.accounts.length!==1||ix.accounts[0]!==account||!Array.isArray(m.innerInstructions)||m.innerInstructions.some(g=>g.index===index&&(!Array.isArray(g.instructions)||g.instructions.length))||typeof ix.data!=='string')return null;
 const b=base58Decode(ix.data);
 if(!b||b.length!==13||b[0]!==2||b[1]!==0||b[2]!==64||b[3]!==7||![4,5].includes(b[12]))return null;
 const keys=msg.accountKeys.map(k=>k.pubkey),n=keys.indexOf(account);
 if(n<0||keys.filter(k=>k===account).length!==1||!safe(m.preBalances[n])||m.preBalances[n]<=0||m.preBalances[n]!==m.postBalances[n])return null;
 const pre=m.preTokenBalances.filter(x=>x.accountIndex===n),post=m.postTokenBalances.filter(x=>x.accountIndex===n);
 if(pre.length!==1||post.length!==1||![TOKEN,TOKEN22].includes(pre[0].programId)||[pre[0],post[0]].some(x=>x.owner!==wallet||x.mint!==mint||x.programId!==pre[0].programId||x.uiTokenAmount?.decimals!==pre[0].uiTokenAmount?.decimals||!raw(x.uiTokenAmount?.amount)))return null;
 for(let j=0;j<index;j++){
  const x=msg.instructions[j],g=m.innerInstructions.filter(v=>v.index===j);
  if(g.some(v=>!Array.isArray(v.instructions)||v.instructions.length))return null;
  if(x.programId===COMPUTE&&!x.accounts?.includes(account))continue;
  if(x.programId===SYSTEM&&x.parsed?.type==='advanceNonce'&&j===0&&x.parsed.info?.nonceAccount!==account&&x.parsed.info?.nonceAuthority!==account&&x.parsed.info?.recentBlockhashesSysvar!==account)continue;
  if(lighthouseSlotGuard(tx,j))continue;
  // An earlier assertion of this exact type must itself be proven.
  if(x.programId==='L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'&&lighthouseTokenAmountGuard(tx,j,{wallet,mint,account,swapIndex}))continue;
  return null;
 }
 const value=b.readBigUInt64LE(4),observed=BigInt(pre[0].uiTokenAmount.amount);
 if(b[12]===4?observed<value:observed>value)return null;
 return {type:'LIGHTHOUSE_OWNED_TOKEN_AMOUNT_BOUND',account,mint,operator:b[12]===4?'GTE':'LTE',boundRaw:value.toString(),observedPreRaw:observed.toString(),instructionIndex:index,deployedBinaryVerified:false};
}
export function deriveHistoryEvidence(tx,opts){
 if(opts.nonceResearch==='amount-guards'){
  const previous=deriveHistoryEvidence(tx,{...opts,nonceResearch:'amm-split'});
  if(!previous||previous.trade||previous.status==='FAILED_TRANSACTION'||previous.qualificationReason!=='UNCLASSIFIED_DIRECT_INSTRUCTION')return previous;
  const next=deriveHistory(tx,opts);
  return next?.trade&&next.qualifiedAdministrativeInstructions?.some(i=>i.type==='LIGHTHOUSE_OWNED_TOKEN_AMOUNT_BOUND')?next:previous;
 }
 if(opts.nonceResearch==='amm-split'){
  const previous=deriveHistoryEvidence(tx,{...opts,nonceResearch:'amm-lifecycle'});
  if(!previous||previous.trade||previous.status==='FAILED_TRANSACTION')return previous;
  const next=deriveHistory(tx,opts);return next?.trade?next:previous;
 }
 if(opts.nonceResearch!=='amm-lifecycle')return deriveHistory(tx,opts);
 const previous=deriveHistory(tx,{...opts,nonceResearch:'amm-wsol'});
 if(!previous||previous.trade||previous.status==='FAILED_TRANSACTION')return previous;
 const next=deriveHistory(tx,opts);
 return next?.trade?next:previous;
}
function deriveHistory(tx,{wallet,signature,slot,observed=[],nonceResearch=false}){
 const m=tx?.meta,msg=tx?.transaction?.message;
 if(!m||!msg||tx.slot!==slot||tx.transaction.signatures?.[0]!==signature)return null;
 const keys=msg.accountKeys?.map(k=>typeof k==='string'?k:k?.pubkey);
 if(!Array.isArray(keys)||keys.some(k=>!key(k)))return null;
 if(m.err!==null){if(!keys.includes(wallet)&&![...(m.preTokenBalances||[]),...(m.postTokenBalances||[])].some(b=>b.owner===wallet))return null;return {version:HISTORY_VERSION,wallet,signature,slot,status:'FAILED_TRANSACTION',execution:executionRoles(tx,wallet),feePayer:keys[0]===wallet,feeLamports:keys[0]===wallet&&safe(m.fee)?String(m.fee):null,blockTime:tx.blockTime??null};}
 const r=reconcileTransaction(tx,{wallet,signature,slot});if(!r)return null;
 const decoded=decodeTransactionEvents(tx);
 const allTrades=decoded.events.filter(e=>(e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name)));
 const events=allTrades.filter(e=>e.fields.user===wallet);
 const changes=r.tokenDeltas.filter(x=>x.delta!=='0'&&x.mint!==SOL);
 // Include lamports in touched wallet-owned token accounts (including wrapped
 // SOL) so rent deposited/reclaimed internally is not double counted.
 let cash=null;
 if(signed(r.walletNativeLamportDelta)&&!r.tokenEvidencePartial){
  let n=BigInt(r.walletNativeLamportDelta),ok=true;const owned=new Set(r.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
  for(const address of owned){
   const i=keys.indexOf(address);
   if(i<0||!safe(m.preBalances[i])||!safe(m.postBalances[i])){ok=false;break}
   n+=BigInt(m.postBalances[i])-BigInt(m.preBalances[i]);
  }
  if(ok)cash=n.toString();
 }
 const out={version:HISTORY_VERSION,wallet,signature,slot,blockTime:tx.blockTime??null,status:'ACCOUNT_CHANGES_ONLY',execution:executionRoles(tx,wallet),mediated:null,qualificationReason:'EVENT_OR_BALANCE_PROOF_INCOMPLETE',balance:r,walletAddressPresent:keys.includes(wallet),
  walletAndTouchedTokenAccountsLamportDelta:cash,eventCount:events.length,decoder:{rejected:decoded.rejected||0,truncated:!!decoded.truncated,failedInvocation:!!decoded.failedInvocation},trade:null};
 if(allTrades.length!==1||events.length!==1||changes.length!==1||cash===null||r.tokenEvidencePartial||decoded.rejected||decoded.truncated||decoded.failedInvocation)return out;
 const e=events[0],f=e.fields,change=changes[0],side=e.program==='pumpfun'?(f.is_buy?'buy':'sell'):e.name==='BuyEvent'?'buy':'sell';
 const base=e.program==='pumpfun'?f.token_amount:side==='buy'?f.base_amount_out:f.base_amount_in;
 const quote=e.program==='pumpfun'?f.quote_amount:side==='buy'?f.quote_amount_in:f.quote_amount_out;
 if(!raw(base)||!raw(quote)||BigInt(base)<=0n||BigInt(quote)<=0n||BigInt(change.delta)!==(side==='buy'?1n:-1n)*BigInt(base)){out.qualificationReason='TRADE_QUANTITY_MISMATCH';return out}
 const compatible=observed.filter(x=>x.wallet===wallet&&x.signature===signature&&x.slot===slot&&x.mint===change.mint&&x.side===side&&x.baseRaw===base&&x.quoteRaw===quote&&x.program===e.program);
 const nativeSol=e.program==='pumpfun'&&f.mint===change.mint&&[SOL,ZERO].includes(f.quote_mint);
 const observedSol=compatible.length===1&&compatible[0].quoteSymbol==='SOL'&&(e.program==='pumpfun'?f.mint===change.mint&&[SOL,ZERO].includes(f.quote_mint):change.accounts.some(a=>a.address===f.user_base_token_account));
 const transientQuote=msg.instructions?.some(i=>i.programId===ATA&&['create','createIdempotent'].includes(i.parsed?.type)&&i.parsed.info?.wallet===wallet&&i.parsed.info?.mint===SOL&&i.parsed.info?.account===f.user_quote_token_account);
 const ammSol=e.program==='pumpswap'&&change.accounts.some(a=>a.address===f.user_base_token_account)&&(transientQuote||r.tokenDeltas.some(t=>t.mint===SOL&&t.accounts.some(a=>a.address===f.user_quote_token_account)));
 if(!['amm-lifecycle','amm-split'].includes(nonceResearch)&&!nativeSol&&!observedSol&&!ammSol){out.qualificationReason='QUOTE_ASSET_UNVERIFIED';return out}
 // Only direct single-swap outer transactions, optional compute budget and
 // associated token creation. Reject arbitrary routing/transfer instructions.
 const ix=msg.instructions;
 if(!Array.isArray(ix))return out;
 const direct=msg.accountKeys.some(k=>k?.pubkey===wallet&&k.signer===true)&&ix.filter(i=>[PUMP,AMM].includes(i.programId)).length===1;
 if(['amm-lifecycle','amm-split'].includes(nonceResearch)){
  if(e.program!=='pumpswap')return out;
  out.mediated=inspectAmmWsol(tx,{wallet,event:e,change,balance:r,cash,side,base,quote},out.execution,{lifecycle:true,split:nonceResearch==='amm-split'});out.qualificationReason=out.mediated.reason;if(!out.mediated.qualified)return out;
 }else if(!direct){out.mediated=inspectMediatedSwap(tx,{wallet,event:e,change,balance:r,cash,side,base,quote,nonceResearch,slotGuard:lighthouseSlotGuard});out.qualificationReason=out.mediated.reason;if(!out.mediated.qualified)return out;}
 const owned=new Set(r.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
 const wrapped=new Set(r.tokenDeltas.filter(t=>t.mint===SOL).flatMap(t=>t.accounts.map(a=>a.address)));
 // A parsed associated-account create can establish transient wrapped SOL
 // ownership even if the account is closed before the transaction ends.
 for(const i of ix)if(i.programId===ATA&&['create','createIdempotent'].includes(i.parsed?.type)&&i.parsed.info?.wallet===wallet&&i.parsed.info?.mint===SOL&&key(i.parsed.info?.account)){owned.add(i.parsed.info.account);wrapped.add(i.parsed.info.account)}
 let external=BigInt(out.mediated?.externalTransferLamports??'0');const externalTransfers=[...(out.mediated?.externalTransfers??[])];
 const administrative=[...(out.mediated?.administrative??[])];
 const innerAbsent=index=>Array.isArray(m.innerInstructions)&&m.innerInstructions.every(g=>g.index!==index||Array.isArray(g.instructions)&&g.instructions.length===0);
 const swapIndex=ix.findIndex(x=>[PUMP,AMM].includes(x.programId));
 const seeded=direct?seededAccountSetup(ix,m,keys,wallet,swapIndex,owned):new Map();
 for(const [index,i] of (direct&&!out.mediated?.ammLifecycleResearch?ix:[]).entries()){
  if([PUMP,AMM,COMPUTE].includes(i.programId))continue;
  const p=i.parsed,info=p?.info;
  if(seeded.has(index)){administrative.push(seeded.get(index));continue}
  if(['clock','lifecycle','nested','amm-wsol','amount-guards'].includes(nonceResearch)){const guard=lighthouseSlotGuard(tx,index);if(guard){administrative.push(guard);continue}}
  if(nonceResearch==='amount-guards'&&e.program==='pumpfun'&&side==='buy'&&nativeSol&&keys[0]===wallet&&change.accounts.length===1){const guard=lighthouseTokenAmountGuard(tx,index,{wallet,mint:change.mint,account:change.accounts[0].address,swapIndex});if(guard){administrative.push(guard);continue}}
  // Existing third-party ATA: successful idempotent check with no CPI.
  // Matching pre/post ownership is required; a later swap may change tokens
  // and lamports, but this instruction itself cannot fund an account.
  if(i.programId===ATA&&p?.type==='createIdempotent'&&info?.source===wallet&&key(info.wallet)&&info.wallet!==wallet&&key(info.account)&&key(info.mint)&&info.systemProgram===SYSTEM&&[TOKEN,TOKEN22].includes(info.tokenProgram)&&innerAbsent(index)){
   const n=keys.indexOf(info.account),pre=m.preTokenBalances.filter(b=>b.accountIndex===n),post=m.postTokenBalances.filter(b=>b.accountIndex===n);
   if(n>=0&&safe(m.preBalances[n])&&m.preBalances[n]>0&&safe(m.postBalances[n])&&m.postBalances[n]>0&&pre.length===1&&post.length===1&&[pre[0],post[0]].every(b=>b.owner===info.wallet&&b.mint===info.mint&&b.programId===info.tokenProgram)){
    administrative.push({type:'THIRD_PARTY_ATA_IDEMPOTENT_EXISTING_NO_FUNDING',account:info.account});continue;
   }
  }
  // AdvanceNonce updates system account state, not spend. Admit only the
  // canonical first instruction, with signer authority, unchanged balance
  // and no token-account involvement or inner calls.
  if(i.programId===SYSTEM&&p?.type==='advanceNonce'&&index===0&&key(info?.nonceAccount)&&info.nonceAccount!==wallet&&keys[0]!==info.nonceAccount&&info.recentBlockhashesSysvar==='SysvarRecentB1ockHashes11111111111111111111'&&keys.includes(info.recentBlockhashesSysvar)&&key(info.nonceAuthority)&&msg.accountKeys.some(k=>k?.pubkey===info.nonceAuthority&&k.signer===true)&&!owned.has(info.nonceAccount)&&innerAbsent(index)){
   const n=keys.indexOf(info.nonceAccount);
   if(n>=0&&safe(m.preBalances[n])&&m.preBalances[n]>0&&m.preBalances[n]===m.postBalances[n]&&![...m.preTokenBalances,...m.postTokenBalances].some(b=>b.accountIndex===n)){
    administrative.push({type:'DURABLE_NONCE_ADVANCE_NO_BALANCE_CHANGE',account:info.nonceAccount});continue;
   }
  }
  // Closing a proven owned non-WSOL account after the swap returns its
  // existing rent to the wallet. Its lamports are already included in cash.
  if([TOKEN,TOKEN22].includes(i.programId)&&p?.type==='closeAccount'&&info?.owner===wallet&&info?.destination===wallet&&owned.has(info?.account)&&!wrapped.has(info.account)&&index>ix.findIndex(x=>[PUMP,AMM].includes(x.programId))&&innerAbsent(index)){
   const n=keys.indexOf(info.account),a=r.tokenDeltas.flatMap(x=>x.accounts).find(x=>x.address===info.account);
   if(n>=0&&a?.postRaw==='0'&&safe(m.preBalances[n])&&m.preBalances[n]>0&&m.postBalances[n]===0&&m.preTokenBalances.some(b=>b.accountIndex===n&&b.owner===wallet&&b.programId===i.programId)&&!m.postTokenBalances.some(b=>b.accountIndex===n)){
    administrative.push({type:'OWNED_TOKEN_ACCOUNT_CLOSE_RENT_INTERNAL',account:info.account,preLamports:String(m.preBalances[n])});continue;
   }
  }
  if(i.programId===ATA&&['create','createIdempotent'].includes(p?.type)&&info?.wallet===wallet&&info?.source===wallet&&key(info?.account))continue;
  if(i.programId===SYSTEM&&p?.type==='transfer'&&info?.source===wallet&&key(info.destination)&&safe(info.lamports)){
   if(!owned.has(info.destination)){external+=BigInt(info.lamports);externalTransfers.push({destination:info.destination,lamports:String(info.lamports)})}
   continue;
  }
  if([TOKEN,TOKEN22].includes(i.programId)&&p?.type==='syncNative'&&wrapped.has(info?.account))continue;
  if([TOKEN,TOKEN22].includes(i.programId)&&p?.type==='closeAccount'&&wrapped.has(info?.account)&&info?.destination===wallet&&info?.owner===wallet)continue;
  out.qualificationReason='UNCLASSIFIED_DIRECT_INSTRUCTION';
  out.rejectedDirectInstruction={programId:i.programId??null,program:i.program??null,type:p?.type??null,sourceIsWallet:info?.source===wallet,ownerIsWallet:info?.owner===wallet,associatedWalletIsWallet:info?.wallet===wallet,destinationIsWallet:info?.destination===wallet,accountIsOwned:owned.has(info?.account),accountIsWrapped:wrapped.has(info?.account),destinationIsOwned:owned.has(info?.destination)};
  return out;
 }
 // Extra native transfers are explicit wallet cash movements, not proven
 // tips/fees. Keep them visible; exclude them from strict swap FIFO.
 out.qualifiedAdministrativeInstructions=administrative;
 out.externalNativeTransfers=externalTransfers;out.externalNativeTransferLamports=external.toString();
 
 if(side==='buy'&&BigInt(cash)>=0n||side==='sell'&&BigInt(cash)<=0n)return out;
 const fee=r.feePayer?r.networkFeeLamports:'0';if(!raw(fee))return out;
 const feeFields={};
 for(const k of ['fee','creator_fee','lp_fee','protocol_fee','coin_creator_fee','cashback','buyback_fee','user_quote_amount_in','user_quote_amount_out'])if(raw(f[k]))feeFields[k]=f[k];
 // Exact transaction-wide observed cash changes, not independent proof of
 // all instruction-level costs or complete wallet cash flow.
 out.status=external>0n?'SWAP_WITH_EXTERNAL_TRANSFERS':!direct?'MEDIATED_SWAP_CASH_FLOW_CANDIDATE':'SINGLE_SWAP_CASH_FLOW_CANDIDATE';
 out.qualificationReason=external>0n?'EXPLICIT_EXTERNAL_TRANSFER':!direct?out.mediated.reason:'DIRECT_SWAP_CANDIDATE';
 out.trade={mint:change.mint,side,baseRaw:base,quoteRaw:quote,cashLamports:(BigInt(cash)<0n?-BigInt(cash):BigInt(cash)).toString(),
  feeLamports:fee,feeFields,externalTransferLamports:external.toString(),attribution:external>0n?'TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS':!direct?'ISOLATED_MEDIATED_ACCOUNT_CASH_FLOW':'ISOLATED_SWAP_CASH_FLOW',executionMode:direct?'DIRECT':'PROGRAM_MEDIATED',executor:out.mediated?.executor??null,thirdPartyNetworkFeeLamports:out.mediated?.thirdPartyNetworkFeeLamports??null,entityNetProfitVerified:false,observedEventKey:compatible.length===1?compatible[0].eventKey:null,program:e.program,
  quoteDifferenceLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))-BigInt(quote)).toString(),
  quoteDifferenceExcludingNetworkFeeLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))-BigInt(quote)+(side==='buy'?-BigInt(fee):BigInt(fee))).toString(),
  cashExcludingNetworkFeeAndExplicitTransfersLamports:((BigInt(cash)<0n?-BigInt(cash):BigInt(cash))+(side==='buy'?-BigInt(fee)-external:BigInt(fee)+external)).toString(),usd:null};
 return out;
}
// Conditional SOL FIFO for observed cash-flow candidates. Unknown acquisitions,
// account discontinuities, ambiguous slots and other transfers invalidate basis.
// No historical USD price is fabricated from a current oracle.
// Use canonical block position only when every participant record in a
// same-slot group has a unique proven index. Unknown order never becomes
// alphabetical-signature FIFO. For DB streams, memory is bounded by one slot.
export function* orderedHistory(records,{presorted=false}={}){
 const source=presorted?records:[...records].sort((a,b)=>a.slot-b.slot||a.signature.localeCompare(b.signature));
 let group=[],slot=null;
 function* flush(){
  if(!group.length)return;
  const valid=group.length===1||group.every(r=>safe(r.transactionIndex))&&new Set(group.map(r=>r.transactionIndex)).size===group.length;
  if(valid&&group.length>1)group.sort((a,b)=>a.transactionIndex-b.transactionIndex);
  for(const record of group)yield {record,ordered:valid};
 }
 for(const r of source){
  if(slot!==null&&r.slot<slot)throw Error('HISTORY_STREAM_NOT_SORTED');
  if(slot!==null&&r.slot!==slot){yield* flush();group=[]}
  slot=r.slot;group.push(r);
 }
 yield* flush();
}
export function reconstructHistory(records,{includeExternalTransfers=false,presorted=false}={}){
 const states=new Map();let matched=0,unknown=0,net=0n,fees=0n,failedFees=0n,breaks=0,ambiguous=0,eligible=0,missing=0,unclassifiedDisposals=0,unknownOpeningBasis=0,transactions=0,canonicalOrderedTransactions=0,unknownNetworkFees=0;
 const feeFields=new Map();let explicitTransfers=0n,matchedBuyCash=0n,matchedSellCash=0n,mediatedCandidates=0,mediatedMatchedSales=0,mediatedThirdPartyFees=0n,matchedThirdPartyFees=0n,mediatedPnl=0n;
 const reasons=new Map(),executors=new Map(),feePayers=new Map();
 const outcomes=[];
 const reset=s=>{s.lots=[];s.head=0;s.qty=0n};
 for(const {record:r,ordered} of orderedHistory(records,{presorted})){
  transactions++;if(r.qualificationReason)reasons.set(r.qualificationReason,(reasons.get(r.qualificationReason)||0)+1);
  if(r.mediated?.qualified&&r.trade){mediatedCandidates++;const t=r.trade;mediatedThirdPartyFees+=BigInt(t.thirdPartyNetworkFeeLamports);const x=executors.get(t.executor)||{program:t.executor,buys:0,sells:0,observedThirdPartyFeeLamports:0n};x[t.side==='buy'?'buys':'sells']++;x.observedThirdPartyFeeLamports+=BigInt(t.thirdPartyNetworkFeeLamports);executors.set(t.executor,x);const payer=r.execution?.feePayer;if(payer)feePayers.set(payer,(feePayers.get(payer)||0)+1)}
  if(ordered&&safe(r.transactionIndex))canonicalOrderedTransactions++;
  if(!ordered)ambiguous++;
  if(raw(r.externalNativeTransferLamports))explicitTransfers+=BigInt(r.externalNativeTransferLamports);
  for(const [k,x] of Object.entries(r.trade?.feeFields||{}))if(raw(x)){const field=r.trade.program+':'+k;feeFields.set(field,(feeFields.get(field)||0n)+BigInt(x))}
  if(r.status==='FAILED_TRANSACTION'){if(raw(r.feeLamports))failedFees+=BigInt(r.feeLamports);else if(r.feePayer)unknownNetworkFees++;continue}
  if(!r.balance||r.balance.tokenEvidencePartial){missing++;for(const s of states.values()){reset(s);s.accounts.clear()}continue}
  if(raw(r.balance.networkFeeLamports))fees+=BigInt(r.balance.networkFeeLamports);
  if(r.balance.feePayer&&!raw(r.balance.networkFeeLamports))unknownNetworkFees++;
  for(const t of r.balance.tokenDeltas||[]){
   if(t.mint===SOL)continue;
   let s=states.get(t.mint);if(!s){s={mint:t.mint,lots:[],head:0,qty:0n,accounts:new Map(),discontinuities:0};states.set(t.mint,s)}
   let consistent=ordered;
   const opening=new Map(s.accounts);
   for(const a of t.accounts){
    if(s.accounts.has(a.address)&&s.accounts.get(a.address)!==a.preRaw){consistent=false;breaks++;s.discontinuities++}
    // An unseen account with nonzero opening inventory has unknown basis.
    if(!s.accounts.has(a.address)&&a.preRaw!=='0')consistent=false;
    opening.set(a.address,a.preRaw);s.accounts.set(a.address,a.postRaw);
   }
   const tr=r.trade?.mint===t.mint&&(includeExternalTransfers||r.trade.attribution!=='TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS')?r.trade:null;
   if(tr)eligible++;
   const preTotal=[...opening.values()].reduce((n,x)=>n+BigInt(x),0n);
   if(preTotal!==s.qty){consistent=false;unknownOpeningBasis++}
   if(!tr&&BigInt(t.delta)<0n)unclassifiedDisposals++;
   if(!consistent||!tr&&t.delta!=='0'){reset(s);if(tr?.side==='sell')unknown++;continue}
   if(!tr)continue;
   const q=BigInt(tr.baseRaw),cash=BigInt(tr.cashLamports);
   if(tr.side==='buy'){s.lots.push({q,cash,blockTime:r.blockTime,thirdPartyFee:BigInt(tr.thirdPartyNetworkFeeLamports??'0'),mediated:tr.executionMode==='PROGRAM_MEDIATED'});s.qty+=q;continue}
   if(q>s.qty){unknown++;reset(s);continue}
   let left=q,cost=0n,age=0n,thirdPartyFee=BigInt(tr.thirdPartyNetworkFeeLamports??'0'),mediated=tr.executionMode==='PROGRAM_MEDIATED',knownAge=Number.isSafeInteger(r.blockTime);
   while(left>0n){const l=s.lots[s.head],take=left<l.q?left:l.q,part=l.cash*take/l.q;cost+=part;const feePart=(l.thirdPartyFee??0n)*take/l.q;thirdPartyFee+=feePart;l.thirdPartyFee=(l.thirdPartyFee??0n)-feePart;mediated||=!!l.mediated;if(Number.isSafeInteger(l.blockTime)&&knownAge&&r.blockTime>=l.blockTime)age+=take*BigInt(r.blockTime-l.blockTime);else knownAge=false;l.cash-=part;l.q-=take;left-=take;s.qty-=take;if(l.q===0n)s.head++}
   if(s.head>=1024&&s.head*2>=s.lots.length){s.lots=s.lots.slice(s.head);s.head=0}
   const pnl=cash-cost;net+=pnl;matched++;if(mediated){mediatedMatchedSales++;mediatedPnl+=pnl;matchedThirdPartyFees+=thirdPartyFee}matchedBuyCash+=cost;matchedSellCash+=cash;outcomes.push({mint:t.mint,signature:r.signature,slot:r.slot,transactionIndex:r.transactionIndex??null,pnlLamports:pnl.toString(),executionMode:mediated?'PROGRAM_MEDIATED_OR_MIXED':'DIRECT',thirdPartyNetworkFeeSensitivityLamports:thirdPartyFee.toString(),pnlAfterThirdPartyNetworkFeeSensitivityLamports:(pnl-thirdPartyFee).toString(),costLamports:cost.toString(),proceedsLamports:cash.toString(),holdingSeconds:knownAge?Number(age/q):null});
  }
 }
 return {version:HISTORY_VERSION,includeExternalTransfers,transactions,cashFlowCandidates:eligible,matchedSales:matched,unknownSales:unknown,
  matchedCashFlowPnlLamports:matched?net.toString():null,matchedAfterAllObservedFailedFeesLamports:matched?(net-failedFees).toString():null,networkFeesLamports:fees.toString(),failedTransactionFeesLamports:failedFees.toString(),
  discontinuities:breaks,ambiguousTransactions:ambiguous,canonicalOrderedTransactions,unknownNetworkFees,explicitExternalTransfersLamports:explicitTransfers.toString(),matchedPurchaseCashLamports:matchedBuyCash.toString(),matchedSaleCashLamports:matchedSellCash.toString(),eventFeeFields:Object.fromEntries([...feeFields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,v.toString()])),mediated:{candidates:mediatedCandidates,matchedSales:mediatedMatchedSales,matchedAccountCashPnlLamports:mediatedMatchedSales?mediatedPnl.toString():null,observedThirdPartyNetworkFeesLamports:mediatedThirdPartyFees.toString(),matchedThirdPartyNetworkFeesLamports:matchedThirdPartyFees.toString(),matchedAfterThirdPartyNetworkFeeSensitivityLamports:mediatedMatchedSales?(mediatedPnl-matchedThirdPartyFees).toString():null,executors:[...executors.values()].sort((a,b)=>a.program.localeCompare(b.program)).map(x=>({...x,observedThirdPartyFeeLamports:x.observedThirdPartyFeeLamports.toString()})),feePayers:[...feePayers].sort(([a],[b])=>a.localeCompare(b)).map(([address,transactions])=>({address,transactions})),qualificationReasons:Object.fromEntries([...reasons].sort(([a],[b])=>a.localeCompare(b))),commonOwnershipVerified:false,externalEconomicCostsVerified:false,netProfitVerified:false},partialTransactions:missing,unclassifiedDisposals,unknownOpeningBasis,netProfitVerified:false,inventoryVerified:false,
  positions:[...states.values()].map(s=>({mint:s.mint,knownObservedRaw:s.qty.toString(),lastTouchedAccounts:[...s.accounts].map(([address,raw])=>({address,raw})),discontinuities:s.discontinuities})),outcomes,
  note:'Conditional SOL cash-flow FIFO of isolated direct and qualified mediated swaps; missing address/owned-account history and unknown basis remain. Fees already included in cash flows, not deducted twice. Failed fees and third-party fee sensitivity separately reported; third-party costs are not proven participant liabilities. Not lifetime net profit.'};
}

const quant=(v,p)=>{if(!v.length)return null;const a=[...v].sort((x,y)=>x-y),i=(a.length-1)*p,l=Math.floor(i);return a[l]+(a[Math.ceil(i)]-a[l])*(i-l)};
export function historyFingerprint(records,ledger,{presorted=false}={}){
 const sizes=new Map(),mints=new Map(),intervals=[],repeatBuys=new Map(),sessions=new Map();
 let prior=null,buys=0,sells=0,reentries=0,netBuy=0n,netSell=0n,mediatedBuys=0,mediatedSells=0;
 for(const {record:r,ordered} of orderedHistory(records,{presorted})){
  if(!r.trade||r.trade.attribution==='TRANSACTION_CASH_INCLUDING_UNATTRIBUTED_TRANSFERS')continue;
  const t=r.trade;if(t.executionMode==='PROGRAM_MEDIATED'){if(t.side==='buy')mediatedBuys++;else mediatedSells++}let x=mints.get(t.mint);if(!x){x={buys:0,sells:0,lastSide:null,lastSlot:null};mints.set(t.mint,x)}
  if(t.side==='buy'){
   buys++;netBuy+=BigInt(t.cashLamports);sizes.set(t.quoteRaw,(sizes.get(t.quoteRaw)||0)+1);
   if(ordered&&x.lastOrdered&&x.lastSide==='sell'&&(x.lastSlot<r.slot||x.lastSlot===r.slot&&safe(x.lastIndex)&&safe(r.transactionIndex)&&x.lastIndex<r.transactionIndex))reentries++;
   x.buys++;repeatBuys.set(t.mint,x.buys);
  }else{sells++;netSell+=BigInt(t.cashLamports);x.sells++}
  x.lastSide=t.side;x.lastSlot=r.slot;x.lastIndex=r.transactionIndex;x.lastOrdered=ordered;
  if(Number.isSafeInteger(r.blockTime)){
   if(prior!==null&&r.blockTime>=prior)intervals.push(r.blockTime-prior);
   prior=r.blockTime;const h=new Date(r.blockTime*1000).getUTCHours();sessions.set(h,(sessions.get(h)||0)+1);
  }
 }
 const mode=[...sizes].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0];
 const holding=ledger.outcomes.map(x=>x.holdingSeconds).filter(Number.isFinite);
 return {version:'MI4C-STRATEGY-FP-3',source:'FINALIZED_ADDRESS_HISTORY_CASH_FLOW_CANDIDATES',buys,sells,mediatedBuys,mediatedSells,distinctMints:mints.size,
  reentryTransitions:reentries,repeatedBuyMints:[...repeatBuys.values()].filter(x=>x>=2).length,modalQuoteLamports:mode?.[0]??null,
  modalBuyShare:buys?(mode?.[1]??0)/buys:null,medianIntervalSeconds:quant(intervals,.5),medianMatchedHoldingSeconds:quant(holding,.5),
  matchedHoldingSamples:holding.length,matchedUnder60Seconds:holding.filter(x=>x<60).length,matchedUnder300Seconds:holding.filter(x=>x<300).length,
  grossCashBuyLamports:netBuy.toString(),grossCashSellLamports:netSell.toString(),utcHours:[...sessions].sort((a,b)=>a[0]-b[0]).map(([hour,count])=>({hour,count})),
  conditionalPnlLamports:ledger.matchedCashFlowPnlLamports,netProfitVerified:false,coverageComplete:false,
  note:'Descriptive recovered direct and qualified mediated-swap activity; no inferred strategy intent, automatic execution, verified profit or common ownership.'};
}
