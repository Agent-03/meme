// DISC.4: conservatively qualify one program-mediated native SOL Pump.fun swap.
// No program, signer or fee payer is assumed to own another account.
// The scope is a single asset account's observed cash flow, not entity profit.
import {base58Decode,base58Encode} from './native-decoder.mjs';
import {createHash} from 'node:crypto';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const SYSTEM='11111111111111111111111111111111';
const COMPUTE='ComputeBudget111111111111111111111111111111';
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const FEE='pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';
const CPI='e445a52e51cb9a1d';
const SOL='So11111111111111111111111111111111111111112';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const hex=ix=>typeof ix?.data==='string'?base58Decode(ix.data)?.toString('hex'):null;
export const MEDIATED_VERSION='DISC4-MEDIATED-1';
export function executionRoles(tx,wallet){
 const msg=tx?.transaction?.message,keys=msg?.accountKeys||[];
 const account=k=>typeof k==='string'?k:k?.pubkey;
 const signerKeys=keys.filter(k=>k?.signer===true).map(account);
 const roots=(msg?.instructions||[]).map(i=>i.programId).filter(key);
 const inner=(tx?.meta?.innerInstructions||[]).flatMap(g=>(g.instructions||[]).map(i=>i.programId)).filter(key);
 return {version:MEDIATED_VERSION,assetAccount:wallet,assetAccountSigner:signerKeys.includes(wallet),
  feePayer:account(keys[0])??null,signerKeys,outerPrograms:[...new Set(roots)],nestedPrograms:[...new Set(inner)],
  transactionFeeLamports:safe(tx?.meta?.fee)?String(tx.meta.fee):null,
  feePaidByAssetAccount:account(keys[0])===wallet,commonOwnershipVerified:false};
}
export function inspectMediatedSwap(tx,{wallet,event,change,balance,cash,side,base,quote,nonceResearch=false,slotGuard=null}){
 const m=tx.meta,msg=tx.transaction.message,roles=executionRoles(tx,wallet);
 const fail=reason=>({qualified:false,reason,roles});
 if(event.program!=='pumpfun')return fail('UNSUPPORTED_MEDIATED_VENUE');
 if(!['buy','sell'].includes(side)||!raw(base)||!raw(quote)||BigInt(base)<=0n||BigInt(quote)<=0n)return fail('INVALID_TRADE_QUANTITY');
 if(event.fields.user!==wallet||event.fields.mint!==change.mint||![SOL,SYSTEM].includes(event.fields.quote_mint))return fail('EVENT_PARTICIPANT_OR_QUOTE_MISMATCH');
 const keys=msg.accountKeys.map(k=>typeof k==='string'?k:k?.pubkey),wi=keys.indexOf(wallet);
 if(wi<0||!msg.accountKeys.every(k=>typeof k?.signer==='boolean')||msg.accountKeys[0]?.signer!==true||!raw(roles.transactionFeeLamports))return fail('ROLE_EVIDENCE_INCOMPLETE');
 if(!balance||balance.tokenEvidencePartial||!Array.isArray(balance.tokenDeltas)||balance.tokenDeltas.some(t=>t.mint!==change.mint&&t.delta!=='0'))return fail('TOKEN_EVIDENCE_INCOMPLETE');
 // No wrapped quote or rent changes in the first mediated qualification path.
 const owned=new Set(balance.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
 if(!owned.size||[...owned].some(a=>{const i=keys.indexOf(a);return i<0||!safe(m.preBalances[i])||!safe(m.postBalances[i])}))return fail('OWNED_ACCOUNT_LAMPORT_CHANGE');
 const changed=[...owned].filter(a=>m.preBalances[keys.indexOf(a)]!==m.postBalances[keys.indexOf(a)]);
 let lifecycle=null;
 if(changed.length){
  if(nonceResearch!=='lifecycle'||changed.length!==1||!roles.assetAccountSigner||!roles.feePaidByAssetAccount||change.mint===SOL||change.accounts.length!==1||change.accounts[0].address!==changed[0])return fail('OWNED_ACCOUNT_LAMPORT_CHANGE');
  const address=changed[0],i=keys.indexOf(address),pre=m.preTokenBalances.filter(b=>b.accountIndex===i),post=m.postTokenBalances.filter(b=>b.accountIndex===i),acct=change.accounts[0];
  const noCpi=j=>Array.isArray(m.innerInstructions)&&m.innerInstructions.every(g=>g.index!==j||Array.isArray(g.instructions)&&g.instructions.length===0);
  const matches=msg.instructions.map((ix,index)=>({ix,index})).filter(({ix})=>ix.parsed?.info?.account===address||ix.parsed?.info?.newAccount===address);
  if(matches.length!==1)return fail('LIFECYCLE_OUTER_EVIDENCE_INCOMPLETE');
  const {ix,index}=matches[0],info=ix.parsed.info,tokenRow=side==='buy'?post[0]:pre[0],program=tokenRow?.programId;
  if(![TOKEN,TOKEN22].includes(program)||tokenRow.owner!==wallet||tokenRow.mint!==change.mint||tokenRow.uiTokenAmount?.decimals!==change.decimals||!noCpi(index)||ix.stackHeight!==1)return fail('LIFECYCLE_TOKEN_EVIDENCE_INCOMPLETE');
  if(side==='buy'){
   if(ix.programId!==SYSTEM||ix.parsed.type!=='createAccountWithSeed'||info.source!==wallet||info.base!==wallet||info.owner!==program||typeof info.seed!=='string'||Buffer.byteLength(info.seed)>32||!safe(info.space)||info.space<165||!safe(info.lamports)||info.lamports<=0||m.preBalances[i]!==0||m.postBalances[i]!==info.lamports||pre.length!==0||post.length!==1||acct.preRaw!=='0'||acct.postRaw!==base||tokenRow.uiTokenAmount.amount!==base)return fail('LIFECYCLE_CREATE_PROOF_MISMATCH');
   const derived=base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(info.seed)).update(base58Decode(program)).digest());
   if(derived!==address)return fail('LIFECYCLE_SEED_MISMATCH');
  }else{
   if(ix.programId!==program||ix.parsed.type!=='closeAccount'||info.owner!==wallet||info.destination!==wallet||m.preBalances[i]<=0||m.postBalances[i]!==0||pre.length!==1||post.length!==0||acct.preRaw!==base||acct.postRaw!=='0'||tokenRow.uiTokenAmount.amount!==base)return fail('LIFECYCLE_CLOSE_PROOF_MISMATCH');
  }
  lifecycle={type:side==='buy'?'MEDIATED_SEEDED_ACCOUNT_CREATE_INTERNAL_RENT':'MEDIATED_ACCOUNT_CLOSE_INTERNAL_RENT',account:address,program,index,rentDeltaLamports:(BigInt(m.postBalances[i])-BigInt(m.preBalances[i])).toString()};
 }
 // Opt-in research path, restricted to signed payer, canonical nonce,
 // unchanged owned account lamports, and explicit isolated outer payments.
 const administrative=[],externalTransfers=[];
 let external=0n,nonceAccepted=false;
 const noInner=index=>Array.isArray(m.innerInstructions)&&m.innerInstructions.every(g=>g.index!==index||Array.isArray(g.instructions)&&g.instructions.length===0);
 const roots=msg.instructions.map((ix,index)=>({ix,index})).filter(({ix,index})=>{
  if(ix.programId===COMPUTE)return false;
  if(!nonceResearch||!roles.assetAccountSigner||!roles.feePaidByAssetAccount)return true;
  const info=ix.parsed?.info;
  if(index===0&&ix.programId===SYSTEM&&ix.parsed?.type==='advanceNonce'&&ix.stackHeight===1&&info?.nonceAuthority===wallet&&key(info.nonceAccount)&&info.nonceAccount!==wallet&&!owned.has(info.nonceAccount)&&info.recentBlockhashesSysvar==='SysvarRecentB1ockHashes11111111111111111111'&&keys.includes(info.recentBlockhashesSysvar)&&noInner(index)){
   const n=keys.indexOf(info.nonceAccount);
   if(n>=0&&safe(m.preBalances[n])&&m.preBalances[n]>0&&m.preBalances[n]===m.postBalances[n]&&![...m.preTokenBalances,...m.postTokenBalances].some(b=>b.accountIndex===n)){
    administrative.push({type:'DURABLE_NONCE_ADVANCE_NO_BALANCE_CHANGE',account:info.nonceAccount});nonceAccepted=true;return false;
   }
  }
  if(nonceAccepted&&lifecycle&&index===lifecycle.index){administrative.push(lifecycle);return false}
  if(nonceAccepted&&lifecycle&&typeof slotGuard==='function'){const guard=slotGuard(tx,index);if(guard){administrative.push(guard);return false}}
  if(nonceAccepted&&ix.programId===SYSTEM&&ix.parsed?.type==='transfer'&&ix.stackHeight===1&&info?.source===wallet&&key(info.destination)&&info.destination!==wallet&&!owned.has(info.destination)&&info.destination!==administrative[0].account&&keys.includes(info.destination)&&safe(info.lamports)&&info.lamports>0&&noInner(index)){
   external+=BigInt(info.lamports);externalTransfers.push({destination:info.destination,lamports:String(info.lamports)});return false;
  }
  return true;
 });
 if(roots.length!==1)return fail('MULTIPLE_OUTER_INSTRUCTIONS');
 const {ix:root,index:rootIndex}=roots[0];
 if(!key(root.programId)||[PUMP,AMM,SYSTEM,TOKEN,TOKEN22,FEE].includes(root.programId)||root.stackHeight!==1||!Array.isArray(root.accounts)||!root.accounts.includes(wallet))return fail('UNSUPPORTED_EXECUTION_ROOT');
 if(lifecycle&&(!nonceAccepted||!root.accounts.includes(lifecycle.account)||(side==='buy'?lifecycle.index>=rootIndex:lifecycle.index<=rootIndex)))return fail('LIFECYCLE_ORDER_MISMATCH');
 const groups=m.innerInstructions;
 if(!Array.isArray(groups)||groups.length!==1||groups[0].index!==rootIndex||!Array.isArray(groups[0].instructions))return fail('INNER_GROUP_INCOMPLETE');
 const instructions=groups[0].instructions;
 // The single trading CPI must be the first child of the outer executor.
 // Subsequent sibling calls may only be executor self-event emissions.
 let tradeOffset=0;
 if(lifecycle&&side==='buy'){
  const init=instructions[0],info=init?.parsed?.info;
  if(init?.programId!==lifecycle.program||init.stackHeight!==2||init.parsed?.type!=='initializeAccount3'||info?.account!==lifecycle.account||info.owner!==wallet||info.mint!==change.mint)return fail('LIFECYCLE_INITIALIZATION_MISMATCH');
  tradeOffset=1;
 }
 const tradeIx=instructions[tradeOffset];
 if(tradeIx?.programId!==PUMP||tradeIx.stackHeight!==2||!Array.isArray(tradeIx.accounts)||!tradeIx.accounts.includes(wallet)||!tradeIx.accounts.includes(change.mint))return fail('MISSING_NESTED_TRADE');
 const eventBytes=CPI+event.payload;
 let eventProof=0,baseTransfers=0,baseNet=0n,closed=false;
 const venueNativeTransfers=[];
 if(lifecycle&&!tradeIx.accounts.includes(lifecycle.account))return fail('LIFECYCLE_TRADE_ACCOUNT_MISMATCH');
 for(const ix of instructions.slice(tradeOffset+1)){
  if(ix.stackHeight===2){
   closed=true;
   if(ix.programId!==root.programId||!hex(ix)?.startsWith(CPI)||!Array.isArray(ix.accounts)||ix.accounts.some(a=>a===wallet||owned.has(a)))return fail('UNCLASSIFIED_EXECUTOR_SIBLING');
   continue;
  }
  if(closed||ix.stackHeight!==3)return fail('UNSUPPORTED_CPI_DEPTH');
  if(ix.programId===PUMP){if(hex(ix)!==eventBytes)return fail('UNCLASSIFIED_VENUE_CPI');eventProof++;continue}
  if(ix.programId===FEE){if(!Array.isArray(ix.accounts)||ix.accounts.some(a=>a===wallet||owned.has(a)))return fail('UNCLASSIFIED_FEE_CPI');continue}
  const info=ix.parsed?.info;
  if([TOKEN,TOKEN22].includes(ix.programId)&&ix.parsed?.type==='transferChecked'&&info?.mint===change.mint&&raw(info.tokenAmount?.amount)&&info.tokenAmount.decimals===change.decimals){
   const source=owned.has(info.source),destination=owned.has(info.destination);
   if(source===destination||!key(info.source)||!key(info.destination)||source&&info.authority!==wallet)return fail('UNATTRIBUTED_TOKEN_TRANSFER');
   if(lifecycle&&(ix.programId!==lifecycle.program||(source?info.source:info.destination)!==lifecycle.account))return fail('LIFECYCLE_TRANSFER_MISMATCH');
   const other=source?info.destination:info.source,otherIndex=keys.indexOf(other);
   const counterparty=[...(m.preTokenBalances||[]),...(m.postTokenBalances||[])].some(b=>b.accountIndex===otherIndex&&b.mint===change.mint&&key(b.owner)&&b.owner!==wallet);
   if(!counterparty)return fail('COUNTERPARTY_TOKEN_EVIDENCE_MISSING');
   baseTransfers++;baseNet+=(destination?1n:-1n)*BigInt(info.tokenAmount.amount);continue;
  }
  // Native transfers inside the isolated venue invocation are admitted only
  // when parsed and involving the asset account as the source or recipient.
  if(ix.programId===SYSTEM&&ix.parsed?.type==='transfer'&&safe(info?.lamports)&&key(info.source)&&key(info.destination)&&
     (info.source===wallet||info.destination===wallet)&&!owned.has(info.source)&&!owned.has(info.destination)){venueNativeTransfers.push({source:info.source,destination:info.destination,lamports:info.lamports});continue}
  return fail('UNCLASSIFIED_VENUE_DESCENDANT');
 }
 if(eventProof!==1||baseTransfers!==1||baseNet!==(side==='buy'?1n:-1n)*BigInt(base)||baseNet!==BigInt(change.delta))return fail('TOKEN_OR_EVENT_PROOF_MISMATCH');
 // A fully successful scoped log must independently contain the same
 // invocation sequence; the upstream decoder already rejects failed/truncated logs.
 const invokes=(m.logMessages||[]).map(l=>typeof l==='string'?l.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/):null).filter(Boolean);
 const expected=msg.instructions.flatMap((i,j)=>[[i.programId,1],...(j===rootIndex?instructions.map(x=>[x.programId,x.stackHeight]):[])]);
 if(invokes.length!==expected.length||expected.some(([p,d],i)=>invokes[i][1]!==p||Number(invokes[i][2])!==d))return fail('LOG_INSTRUCTION_MISMATCH');
 const fee=roles.feePaidByAssetAccount?BigInt(roles.transactionFeeLamports):0n;
 let expectedCash=(side==='buy'?-BigInt(quote):BigInt(quote))-fee,reason='EXACT_NESTED_NATIVE_SWAP';
 let eventFeeReconciliation=null;
 if(nonceAccepted){
  // Preserve V7 sell-only mode; V8 adds exactly the witnessed
  // buy_exact_quote_in structure with independent venue transfer proof.
  const f=event.fields;
  if(!raw(f.fee)||!raw(f.creator_fee)||f.sol_amount!==quote)return fail('NONCE_RESEARCH_EVENT_FEE_PROOF_UNSUPPORTED');
  const venueFees=BigInt(f.fee)+BigInt(f.creator_fee);
  if(side==='sell'){
   if(venueFees>=BigInt(quote))return fail('NONCE_RESEARCH_EVENT_FEE_PROOF_UNSUPPORTED');
   expectedCash=BigInt(quote)-venueFees-fee-external;
   if(expectedCash<=0n)return fail('NONCE_RESEARCH_NONPOSITIVE_PROCEEDS');
   reason=external>0n?'EXACT_NONCE_NESTED_NATIVE_SELL_WITH_OUTFLOWS':'EXACT_NONCE_NESTED_NATIVE_SELL';
  }else{
   if(!['buy-sell','clock','lifecycle'].includes(nonceResearch)||f.ix_name!=='buy_exact_quote_in'||f.quote_transfer_fee!=='0'||f.block0_fee!=='0')return fail('NONCE_RESEARCH_EVENT_FEE_PROOF_UNSUPPORTED');
   const spend=BigInt(quote)+venueFees;
   const transfer=venueNativeTransfers[0];
   if(venueNativeTransfers.length!==1||transfer.source!==wallet||transfer.destination===wallet||!tradeIx.accounts.includes(transfer.destination)||BigInt(transfer.lamports)!==spend)return fail('NONCE_RESEARCH_BUY_VENUE_TRANSFER_MISMATCH');
   expectedCash=-spend-fee-external;
   reason=external>0n?'EXACT_NONCE_NESTED_NATIVE_BUY_WITH_OUTFLOWS':'EXACT_NONCE_NESTED_NATIVE_BUY';
  }
  eventFeeReconciliation={grossQuoteLamports:quote,eventFeeLamports:f.fee,creatorFeeLamports:f.creator_fee,networkFeeLamports:fee.toString(),explicitExternalLamports:external.toString(),expectedCashLamports:expectedCash.toString(),...(side==='buy'?{venueSpendLamports:(BigInt(quote)+venueFees).toString(),venueTransfer:venueNativeTransfers[0]}:{})};
 }
 if(BigInt(cash)!==expectedCash||(lifecycle?BigInt(balance.walletNativeLamportDelta)+BigInt(lifecycle.rentDeltaLamports)!==expectedCash:balance.walletNativeLamportDelta!==cash))return fail('EXACT_SOL_FLOW_MISMATCH');
 return {qualified:true,reason,roles,executor:root.programId,rootIndex,venueProgram:PUMP,...(nonceAccepted?{nonceResearch:true,administrative,externalTransfers,externalTransferLamports:external.toString(),eventFeeReconciliation}:{}),
  ...(lifecycle?{lifecycleResearch:lifecycle}:{}),baseTransferCount:baseTransfers,eventProofCount:eventProof,assetAccountCashFlowLamports:cash,
  participantNetworkFeeLamports:fee.toString(),thirdPartyNetworkFeeLamports:roles.feePaidByAssetAccount?'0':roles.transactionFeeLamports,
  externalEconomicCostsVerified:false,commonOwnershipVerified:false};
}
