// Diagnostic partition only. Never changes cash-flow or inventory qualification.
const SOL='So11111111111111111111111111111111111111112';
const COMPUTE='ComputeBudget111111111111111111111111111111';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const tradeEvent=e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const shape=i=>({program:i?.programId??null,type:i?.parsed?.type??null,stackHeight:i?.stackHeight??null});
export function qualificationShape(tx,wallet,r,decoded,observed){
 const m=tx.meta,msg=tx.transaction.message,events=decoded.events.filter(tradeEvent),participant=events.filter(e=>e.fields.user===wallet);
 const nonNativeChanges=r.balance?.tokenDeltas?.filter(d=>d.mint!==SOL&&d.delta!=='0')??[];
 const issues=[];
 if(events.length!==1)issues.push('TRANSACTION_TRADE_EVENT_COUNT_NOT_ONE');
 if(participant.length!==1)issues.push('PARTICIPANT_TRADE_EVENT_COUNT_NOT_ONE');
 if(!r.balance)issues.push('BALANCE_EVIDENCE_ABSENT');
 else{
  if(nonNativeChanges.length!==1)issues.push('NON_NATIVE_CHANGED_MINT_COUNT_NOT_ONE');
  if(r.balance.tokenEvidencePartial)issues.push('TOKEN_EVIDENCE_PARTIAL');
  for(const issue of r.balance.issues??[])issues.push('RECON:'+issue);
 }
 if(r.walletAndTouchedTokenAccountsLamportDelta==null)issues.push('COMBINED_CASH_UNAVAILABLE');
 if(decoded.rejected)issues.push('DECODER_REJECTED');
 if(decoded.truncated)issues.push('DECODER_TRUNCATED');
 if(decoded.failedInvocation)issues.push('DECODER_FAILED_INVOCATION');
 const roots=msg.instructions.map((i,index)=>({...shape(i),index})).filter(i=>i.program!==COMPUTE);
 const groups=Array.isArray(m.innerInstructions)?m.innerInstructions:null;
 const venues=(groups??[]).flatMap(g=>g.instructions.map((i,childIndex)=>({...shape(i),outerIndex:g.index,childIndex})).filter(i=>[PUMP,AMM].includes(i.program)&&i.stackHeight===2));
 const owned=r.balance?.tokenDeltas?.flatMap(d=>d.accounts.map(a=>a.address))??[];
 const ownedChanges=owned.map(address=>{
  const index=msg.accountKeys.findIndex(k=>k.pubkey===address),pre=m.preBalances?.[index],post=m.postBalances?.[index];
  return {address,pre:safe(pre)?String(pre):null,post:safe(post)?String(post):null};
 }).filter(a=>a.pre===null||a.post===null||a.pre!==a.post);
 return {status:r.status,reason:r.qualificationReason??'NO_REASON',canonicalRows:observed.length,canonicalVenues:[...new Set(observed.map(o=>o.program))].sort(),quoteAssets:[...new Set(observed.map(o=>o.quoteSymbol))].sort(),walletSigner:msg.accountKeys.some(k=>k.pubkey===wallet&&k.signer===true),walletFeePayer:msg.accountKeys[0]?.pubkey===wallet,outerPrograms:roots.map(i=>i.program),outerInstructionTypes:roots.map(i=>i.type),nestedVenueCalls:venues.map(v=>({program:v.program,outerProgram:msg.instructions[v.outerIndex]?.programId??null,firstChild:v.childIndex===0})),innerEvidencePresent:groups!==null,tradeEvents:events.length,participantTradeEvents:participant.length,changedNonNativeMints:nonNativeChanges.length,ownedLamportChangeCount:ownedChanges.length,issues:[...new Set(issues)].sort(),rejectedDirectInstruction:r.rejectedDirectInstruction??null};
}
export function groupQualification(rows){
 const byReason=new Map(),byShape=new Map();
 for(const {shape,witness} of rows){
  const k=shape.reason,g=byReason.get(k)??{reason:k,count:0,tradeRows:0,issues:{},wallets:new Set()};
  g.count++;g.tradeRows+=shape.canonicalRows;g.wallets.add(witness.wallet);
  for(const issue of shape.issues)g.issues[issue]=(g.issues[issue]??0)+1;
  byReason.set(k,g);
  const id=JSON.stringify(shape),h=byShape.get(id)??{shape,count:0,examples:[]};
  h.count++;if(h.examples.length<2)h.examples.push(witness);byShape.set(id,h);
 }
 return {participantRecords:rows.length,reasons:[...byReason.values()].map(g=>({...g,wallets:g.wallets.size})).sort((a,b)=>b.count-a.count),shapes:[...byShape.values()].sort((a,b)=>b.count-a.count)};
}
