// Independent transaction-local complex economics. Never modifies FIFO.
import {base58Decode} from './native-decoder.mjs';
const SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',T22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',COMPUTE='ComputeBudget111111111111111111111111111111';
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const inc=(m,k,v)=>m.set(k,(m.get(k)??0n)+v);
const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0n);
const trade=e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name);
export function complexEconomics(tx,wallet,r,decoded,observed){
 const m=tx.meta,msg=tx.transaction.message;
 const fail=reason=>({graph:{status:'UNRESOLVED',reason},intermediary:{status:'UNRESOLVED'},cycle:{status:'UNRESOLVED'},fees:{status:'UNRESOLVED'},events:{status:'UNRESOLVED'},assets:{status:'UNRESOLVED'},netProfitVerified:false});
 if(m.err!==null||r.balance?.tokenEvidencePartial!==false||decoded.rejected||decoded.truncated||decoded.failedInvocation||![m.innerInstructions,m.preTokenBalances,m.postTokenBalances,m.preBalances,m.postBalances,msg.accountKeys,msg.instructions].every(Array.isArray))return fail('INCOMPLETE_INPUT');
 const keys=msg.accountKeys.map(k=>k.pubkey),idx=new Map(keys.map((k,i)=>[k,i])),wi=idx.get(wallet);
 if(wi===undefined||idx.size!==keys.length||!keys.every(key)||m.preBalances.length!==keys.length||m.postBalances.length!==keys.length||![...m.preBalances,...m.postBalances].every(safe)||!safe(m.fee))return fail('INVALID_ACCOUNTS');
 const lam=a=>BigInt(m.postBalances[idx.get(a)])-BigInt(m.preBalances[idx.get(a)]);
 const groups=new Map(),nodes=[];
 for(const g of m.innerInstructions){if(!safe(g.index)||g.index>=msg.instructions.length||groups.has(g.index)||!Array.isArray(g.instructions))return fail('INVALID_CPI_GROUP');groups.set(g.index,g.instructions)}
 for(const [outer,ix] of msg.instructions.entries()){
  if(ix.stackHeight!==1)return fail('OUTER_DEPTH');
  const root={ix,order:nodes.length,parent:null,outer,depth:1};nodes.push(root);const stack=[root];
  for(const i of groups.get(outer)??[]){const d=i.stackHeight;if(!Number.isInteger(d)||d<2||d>stack.length+1)return fail('CPI_DEPTH');stack.length=d-1;const n={ix:i,order:nodes.length,parent:stack.at(-1),outer,depth:d};nodes.push(n);stack.push(n)}
 }
 const pre=new Map(),post=new Map(),stable=new Map(),lifecycle=[];
 for(const [rows,map] of [[m.preTokenBalances,pre],[m.postTokenBalances,post]])for(const b of rows){const a=keys[b.accountIndex],u=b.uiTokenAmount;if(!a||map.has(a)||!key(b.owner)||!key(b.mint)||![TOKEN,T22].includes(b.programId)||!raw(u?.amount)||!safe(u.decimals)||u.decimals>18)return fail('TOKEN_ROW_INVALID');map.set(a,{owner:b.owner,mint:b.mint,program:b.programId,decimals:u.decimals,raw:u.amount})}
 for(const a of new Set([...pre.keys(),...post.keys()])){
  const x=pre.get(a),y=post.get(a);
  if(x&&y&&['owner','mint','program','decimals'].every(k=>x[k]===y[k]))stable.set(a,{...x,preRaw:x.raw,postRaw:y.raw,delta:BigInt(y.raw)-BigInt(x.raw)});
  else lifecycle.push({account:a,pre:x??null,post:y??null,lamportDelta:lam(a).toString()});
 }
 const owned=new Set([...stable].filter(([,b])=>b.owner===wallet).map(([a])=>a)),ownedLifecycle=lifecycle.filter(x=>x.pre?.owner===wallet||x.post?.owner===wallet);
 const ledger=new Map(),legs=[],tokenIssues=[],nativeLegs=[],nativeIssues=[];
 const issue=(n,reason,accounts=[])=>({order:n.order,program:n.ix.programId,type:n.ix.parsed?.type??null,reason,accounts:[...new Set(accounts)]});
 for(const n of nodes){
  const i=n.ix,z=i.parsed?.info??{},type=i.parsed?.type,refs=[...Object.values(z).flatMap(v=>Array.isArray(v)?v:typeof v==='string'?[v]:[]),...(i.accounts??[])].filter(a=>idx.has(a));
  if(i.programId===SYS){
   if(type==='transfer'&&idx.has(z.source)&&idx.has(z.destination)&&safe(z.lamports)){nativeLegs.push({order:n.order,source:z.source,destination:z.destination,lamports:String(z.lamports)});}
   else if(refs.includes(wallet)||refs.some(a=>owned.has(a)))nativeIssues.push(issue(n,'UNSUPPORTED_NATIVE_OPERATION',refs));
   continue;
  }
  if(![TOKEN,T22].includes(i.programId))continue;
  if(!['transfer','transferChecked','transferCheckedWithFee'].includes(type)){tokenIssues.push(issue(n,'NON_TRANSFER_TOKEN_OPERATION',refs));continue}
  const x=stable.get(z.source),y=stable.get(z.destination),checked=type!=='transfer',amount=checked?z.tokenAmount?.amount:z.amount,explicit=type==='transferCheckedWithFee',fee=explicit?z.feeAmount?.amount:'0';
  // Some successful parsed CPI transfers encode the authority twice:
  // multisigAuthority and one identical signer. Preserve that representation
  // without inferring a multisig configuration or ownership relationship.
  const directAuthority=z.authority!==undefined&&z.multisigAuthority===undefined&&z.signers===undefined;
  const repeatedAuthority=z.authority===undefined&&Array.isArray(z.signers)&&z.signers.length===1&&z.signers[0]===z.multisigAuthority;
  const authority=directAuthority?z.authority:repeatedAuthority?z.multisigAuthority:null;
  let blocker=null;
  if(!x||!y)blocker='TOKEN_ENDPOINT_NOT_STABLE';
  else if(z.source===z.destination)blocker='SELF_TRANSFER_UNSUPPORTED';
  else if(x.mint!==y.mint||x.program!==i.programId||y.program!==i.programId||x.decimals!==y.decimals)blocker='TOKEN_ENDPOINT_IDENTITY_CONFLICT';
  else if(!raw(amount)||!raw(fee)||BigInt(amount)<=0n||BigInt(fee)>BigInt(amount))blocker='TOKEN_RAW_QUANTITY_INVALID';
  else if(checked&&(z.mint!==x.mint||z.tokenAmount?.decimals!==x.decimals)||explicit&&(i.programId!==T22||z.feeAmount?.decimals!==x.decimals))blocker='TOKEN_CHECKED_QUANTITY_OR_FEE_CONFLICT';
  else if(!key(authority)||!idx.has(authority))blocker='TOKEN_AUTHORITY_REPRESENTATION_UNSUPPORTED';
  if(blocker){
   tokenIssues.push({...issue(n,'UNPROVEN_TRANSFER_ENDPOINT_OR_QUANTITY',refs),blocker,source:z.source??null,destination:z.destination??null,sourcePrePresent:pre.has(z.source),sourcePostPresent:post.has(z.source),destinationPrePresent:pre.has(z.destination),destinationPostPresent:post.has(z.destination)});continue;
  }
  const debit=BigInt(amount),credit=debit-BigInt(fee);
  inc(ledger,z.source,-debit);inc(ledger,z.destination,credit);
  legs.push({order:n.order,outer:n.outer,parentOrder:n.parent?.order??null,parentProgram:n.parent?.ix.programId??null,source:z.source,destination:z.destination,sourceOwner:x.owner,destinationOwner:y.owner,authority,...(repeatedAuthority?{authorityEncoding:'REPEATED_SINGLE_SIGNER'}:{}),mint:x.mint,decimals:x.decimals,program:i.programId,encoding:type,debitRaw:amount,creditRaw:credit.toString(),explicitFeeRaw:fee});
 }
 const balanceRows=[...stable].map(([account,b])=>({account,owner:b.owner,mint:b.mint,decimals:b.decimals,program:b.program,preRaw:b.preRaw,postRaw:b.postRaw,observedDeltaRaw:b.delta.toString(),transferDeltaRaw:(ledger.get(account)??0n).toString(),residualRaw:(b.delta-(ledger.get(account)??0n)).toString(),lamportDelta:lam(account).toString()}));
 const balances=new Map(balanceRows.map(b=>[b.account,b]));
 const exactAccount=a=>balances.has(a)&&balances.get(a).residualRaw==='0'&&!tokenIssues.some(x=>x.accounts.includes(a));
 const exactLeg=l=>exactAccount(l.source)&&exactAccount(l.destination);
 const ownLegs=legs.filter(l=>owned.has(l.source)||owned.has(l.destination)),ownEndpoints=new Set(ownLegs.flatMap(l=>[l.source,l.destination]));
 const ownedExact=owned.size>0&&!ownedLifecycle.length&&[...owned].every(exactAccount)&&[...ownEndpoints].every(exactAccount)&&!tokenIssues.some(i=>i.accounts.includes(wallet)||!i.accounts.length)&&ownLegs.every(l=>!owned.has(l.source)||l.authority===wallet);
 const native=lam(wallet),payer=wi===0,signed=msg.accountKeys[wi].signer===true;
 const observedNative=sum(nativeLegs,l=>(l.destination===wallet?BigInt(l.lamports):0n)-(l.source===wallet?BigInt(l.lamports):0n))-(payer?BigInt(m.fee):0n);
 const rentExact=!ownedLifecycle.length&&[...owned].every(a=>lam(a)===(stable.get(a).mint===SOL?stable.get(a).delta:0n));
 const assetMap=new Map();
 for(const a of owned){const b=stable.get(a),v=assetMap.get(b.mint)??{mint:b.mint,decimals:b.decimals,delta:0n,accounts:[],decimalConflict:false};if(v.decimals!==b.decimals)v.decimalConflict=true;v.delta+=b.delta;v.accounts.push(balances.get(a));assetMap.set(b.mint,v)}
 const vector=[...assetMap.values()].map(v=>({...v,deltaRaw:v.delta.toString(),delta:undefined}));
 const wsol=assetMap.get(SOL)?.delta??0n,combined=native+wsol,flat=[...owned].filter(a=>stable.get(a).mint!==SOL).every(a=>stable.get(a).delta===0n),allFlat=[...owned].every(a=>stable.get(a).delta===0n);
 const explicitFees=legs.filter(l=>l.encoding==='transferCheckedWithFee').map(l=>({...l,endpointReconciled:exactLeg(l)}));
 // Ordinary Token-2022 instructions may omit withheld fees. A residual is
 // only a candidate, never a fee admission without historical mint state.
 const implicitCandidates=balanceRows.filter(b=>b.program===T22&&BigInt(b.residualRaw)<0n&&legs.some(l=>l.destination===b.account&&l.encoding!=='transferCheckedWithFee')).map(b=>({account:b.account,mint:b.mint,unexplainedShortfallRaw:(-BigInt(b.residualRaw)).toString(),unresolvedTokenOperationsTouchAccount:tokenIssues.filter(i=>i.accounts.includes(b.account)).map(i=>i.order),feeVerified:false}));
 const eventRows=[],used=new Set(),allEvents=decoded.events.filter(trade),eventMultiplicity=new Map();
 for(const e of allEvents){const k=JSON.stringify([e.program,e.payload]);eventMultiplicity.set(k,(eventMultiplicity.get(k)??0)+1)}
 for(const [eventIndex,e] of allEvents.entries()){
  const f=e.fields,program=e.program==='pumpswap'?AMM:PUMP,buy=e.program==='pumpswap'?e.name==='BuyEvent':f.is_buy===true,side=buy?'buy':'sell';
  const matches=nodes.filter(n=>n.ix.programId===program&&n.parent?.ix.programId===program&&typeof n.ix.data==='string'&&base58Decode(n.ix.data)?.toString('hex')==='e445a52e51cb9a1d'+e.payload);
  const canon=observed.filter(o=>o.payload===e.payload&&o.program===e.program&&o.wallet===f.user&&o.side===side);
  const row={eventIndex,program:e.program,side,user:f.user,canonicalEventKeys:canon.map(o=>o.eventKey),scope:'EVENT_LEG_NOT_ALLOCATED_TRANSACTION_PNL',status:'UNRESOLVED'};
  if(eventMultiplicity.get(JSON.stringify([e.program,e.payload]))!==1||matches.length!==1||used.has(matches[0].order)){row.reason='EVENT_CPI_AMBIGUOUS';eventRows.push(row);continue}
  const cpi=matches[0],v=cpi.parent;used.add(cpi.order);row.venueOrder=v.order;row.eventOrder=cpi.order;
  if(!v.ix.accounts?.includes(f.user)||e.program!=='pumpswap'){row.reason='VENUE_ECONOMICS_UNSUPPORTED';eventRows.push(row);continue}
  const b=f.user_base_token_account,q=f.user_quote_token_account,B=stable.get(b),Q=stable.get(q),base=buy?f.base_amount_out:f.base_amount_in,quote=buy?f.quote_amount_in:f.quote_amount_out,user=buy?f.user_quote_amount_in:f.user_quote_amount_out;
  if(!B||!Q||B.owner!==f.user||Q.owner!==f.user||B.mint===Q.mint||Q.mint!==SOL||![b,q,f.pool].every(a=>v.ix.accounts.includes(a))||![base,quote,user,f.lp_fee,f.protocol_fee,f.coin_creator_fee,f.buyback_fee].every(raw)||f.cashback!=='0'){row.reason='EVENT_ACCOUNT_OR_QUOTE_PROOF';eventRows.push(row);continue}
  if(f.user===wallet&&(canon.length!==1||canon[0].mint!==B.mint||canon[0].quoteSymbol!=='SOL'||canon[0].baseRaw!==base||canon[0].quoteRaw!==quote)){row.reason='CANONICAL_EVENT_QUANTITY';eventRows.push(row);continue}
  const total=BigInt(f.lp_fee)+BigInt(f.protocol_fee)+BigInt(f.coin_creator_fee),gross=BigInt(quote),u=BigInt(user);
  let cost;if(buy&&f.ix_name==='buy_exact_quote_in_v2'&&gross===u+total)cost=gross;else if(buy&&f.ix_name==='buy_v2'&&u===gross+total)cost=u;else if(!buy&&u===gross-total)cost=u;else{row.reason='EVENT_FEE_FORMULA';eventRows.push(row);continue}
  const ls=legs.filter(l=>l.parentOrder===v.order&&(l.source===b||l.destination===b||l.source===q||l.destination===q)),bl=ls.filter(l=>l.source===b||l.destination===b),ql=ls.filter(l=>l.source===q||l.destination===q);
  const bd=sum(bl,l=>(l.destination===b?BigInt(l.creditRaw):0n)-(l.source===b?BigInt(l.debitRaw):0n)),qd=sum(ql,l=>(l.destination===q?BigInt(l.creditRaw):0n)-(l.source===q?BigInt(l.debitRaw):0n));
  row.baseMint=B.mint;row.baseEventRaw=base;row.baseTransferDeltaRaw=bd.toString();row.quoteMint=Q.mint;row.quoteTransferDeltaRaw=qd.toString();row.expectedQuoteDeltaRaw=(buy?-cost:cost).toString();row.transferOrders=ls.map(l=>l.order);
  if(cost<=0n||BigInt(base)<=0n||bl.length!==1||!ql.length||ls.some(l=>!exactLeg(l)||l.order>=cpi.order)||bl.some(l=>buy?l.destination!==b||l.sourceOwner!==f.pool||l.authority!==f.pool:l.source!==b||l.destinationOwner!==f.pool||l.authority!==f.user)||ql.some(l=>buy?l.source!==q||l.authority!==f.user:l.destination!==q||l.sourceOwner!==f.pool||l.authority!==f.pool)||bd!==(buy?BigInt(base):-BigInt(base))||qd!==(buy?-cost:cost)){row.reason='EVENT_TRANSFER_RECONCILIATION';eventRows.push(row);continue}
  row.status='EXACT_PARTICIPANT_LEG';row.reason=null;row.venueQuoteRaw=cost.toString();row.networkFeeAllocated=false;eventRows.push(row);
 }
 // Group direct child token legs by invocation. A group represents an
 // observed asset exchange shape, not verified semantics of unknown venues.
 const byInvocation=new Map();
 for(const l of ownLegs){const k=l.parentOrder;if(k===null)continue;const a=byInvocation.get(k)??[];a.push(l);byInvocation.set(k,a)}
 const exchangeGroups=[];
 for(const [order,ls] of byInvocation){
  const n=nodes[order],ins=ls.filter(l=>owned.has(l.source)&&!owned.has(l.destination)),outs=ls.filter(l=>owned.has(l.destination)&&!owned.has(l.source)),inMints=new Set(ins.map(l=>l.mint)),outMints=new Set(outs.map(l=>l.mint)),inAccounts=new Set(ins.map(l=>l.source)),outAccounts=new Set(outs.map(l=>l.destination));
  if([TOKEN,T22,SYS,COMPUTE].includes(n.ix.programId)||!ins.length||!outs.length||ins.length+outs.length!==ls.length||inMints.size!==1||outMints.size!==1||inAccounts.size!==1||outAccounts.size!==1||ins[0].mint===outs[0].mint||ls.some(l=>!exactLeg(l))||ins.some(l=>l.authority!==wallet))continue;
  exchangeGroups.push({order,outer:n.outer,program:n.ix.programId,inputMint:ins[0].mint,inputAccount:ins[0].source,inputRaw:sum(ins,l=>BigInt(l.debitRaw)).toString(),outputMint:outs[0].mint,outputAccount:outs[0].destination,outputRaw:sum(outs,l=>BigInt(l.creditRaw)).toString(),transferOrders:ls.map(l=>l.order)});
 }
 exchangeGroups.sort((a,b)=>a.order-b.order);
 const covered=new Set(exchangeGroups.flatMap(g=>g.transferOrders)),orderedChain=exchangeGroups.length>=2&&exchangeGroups.every((g,i)=>i===0||exchangeGroups[i-1].outputAccount===g.inputAccount&&exchangeGroups[i-1].outputRaw===g.inputRaw&&Math.max(...exchangeGroups[i-1].transferOrders)<g.order),first=exchangeGroups[0],last=exchangeGroups.at(-1);
 const participantEvents=eventRows.filter(e=>e.user===wallet),eventKeys=participantEvents.flatMap(e=>e.canonicalEventKeys);
 const eventBound=participantEvents.length>0&&participantEvents.every(e=>e.status==='EXACT_PARTICIPANT_LEG'&&exchangeGroups.some(g=>g.order===e.venueOrder))&&eventKeys.length===observed.length&&new Set(eventKeys).size===eventKeys.length&&observed.every(o=>eventKeys.includes(o.eventKey));
 const ownNative=nativeLegs.filter(l=>l.source===wallet||l.destination===wallet),externalOut=sum(ownNative,l=>l.source===wallet&&l.destination!==wallet?BigInt(l.lamports):0n);
 const lamportConserved=sum(keys,lam)===-BigInt(m.fee);
 const noOwnedNativeFunding=nativeLegs.every(l=>BigInt(l.lamports)===0n||!owned.has(l.source)&&!owned.has(l.destination));
 const closedCycle=signed&&payer&&lamportConserved&&noOwnedNativeFunding&&ownedExact&&rentExact&&flat&&observedNative===native&&!nativeIssues.length&&ownNative.every(l=>l.source===wallet&&l.destination!==wallet&&!owned.has(l.destination))&&orderedChain&&first.inputMint===SOL&&last.outputMint===SOL&&first.inputAccount===last.outputAccount&&covered.size===ownLegs.length&&ownLegs.every(l=>covered.has(l.order))&&eventBound&&BigInt(last.outputRaw)-BigInt(first.inputRaw)===wsol&&combined===wsol-BigInt(m.fee)-externalOut;
 const cycle={status:closedCycle?'EXACT_OBSERVED_SOL_CYCLE':signed&&flat&&rentExact?'SIGNED_FLAT_TOKEN_BALANCE_OBSERVATION':'UNRESOLVED',exchangeGroups,orderedChain,allOwnedTransfersCovered:ownLegs.every(l=>covered.has(l.order)),nativeReconciled:observedNative===native,transactionLamportsConserved:lamportConserved,noOwnedNativeFunding,networkFeeLamports:payer?String(m.fee):null,explicitNativeOutflowLamports:externalOut.toString(),combinedSolEquivalentDeltaLamports:rentExact?combined.toString():null,...(closedCycle?{inputWsolRaw:first.inputRaw,outputWsolRaw:last.outputRaw,transactionNetLamports:combined.toString(),positive:combined>0n}:{}),strategyEdgeVerified:false,netProfitVerified:false};
 const intermediaryLegs=eventRows.filter(e=>e.user===wallet&&e.status==='EXACT_PARTICIPANT_LEG');
 const intermediaryExact=!signed&&!payer&&lamportConserved&&native===0n&&allFlat&&rentExact&&ownedExact&&intermediaryLegs.length>0&&participantEvents.every(e=>e.status==='EXACT_PARTICIPANT_LEG')&&eventKeys.length===observed.length&&new Set(eventKeys).size===eventKeys.length&&observed.every(o=>eventKeys.includes(o.eventKey))&&ownLegs.length>0;
 const intermediary={status:intermediaryExact?'RECONCILED_FLAT_INTERMEDIARY_ACTIVITY':'UNRESOLVED',eventLegs:intermediaryLegs.map(e=>e.eventIndex),assetEndpoints:ownLegs.map(l=>({order:l.order,mint:l.mint,source:l.source,destination:l.destination,sourceOwner:l.sourceOwner,destinationOwner:l.destinationOwner,debitRaw:l.debitRaw,creditRaw:l.creditRaw})),beneficialOwnershipVerified:false,routePriceVerified:false,netProfitVerified:false};
 return {graph:{status:ownedExact?'OWNED_AND_TOUCHED_ENDPOINTS_RECONCILED':'PARTIAL',nodeCount:nodes.length,nodes:nodes.map(n=>({order:n.order,parentOrder:n.parent?.order??null,outer:n.outer,depth:n.depth,program:n.ix.programId,type:n.ix.parsed?.type??null})),transfers:legs,balances:balanceRows,lifecycle,tokenIssues,nativeLegs,nativeIssues,ownedExact},intermediary,cycle,fees:{status:explicitFees.some(l=>l.endpointReconciled)?'EXPLICIT_FEE_RECONCILED':implicitCandidates.length?'UNEXPLAINED_SHORTFALL':'NO_PROVEN_FEE',explicitFees,implicitCandidates,historicalMintFeeScheduleVerified:false},events:{status:eventRows.length&&eventRows.every(e=>e.status==='EXACT_PARTICIPANT_LEG')?'ALL_EVENT_LEGS_RECONCILED':eventRows.some(e=>e.status==='EXACT_PARTICIPANT_LEG')?'PARTIAL_EVENT_LEGS':'UNRESOLVED',records:eventRows,transactionNetworkFeeLamports:String(m.fee),feeAllocatedToEvents:false},assets:{status:ownedExact&&rentExact&&!vector.some(v=>v.decimalConflict)?'ACCOUNT_LOCAL_RAW_VECTOR_RECONCILED':'PARTIAL',vector,ownedLifecycle,nativeLamportDelta:native.toString(),wsolDeltaRaw:wsol.toString(),combinedSolEquivalentDeltaLamports:rentExact?combined.toString():null,nonNativeAssetsPriced:false,inventoryAdmission:false},netProfitVerified:false};
}
