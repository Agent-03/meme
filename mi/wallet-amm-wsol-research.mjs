// Opt-in, isolated nested PumpSwap with existing base account and either
// persistent or fully created/closed ATA WSOL. No route or ownership inference.
import {base58Decode,base58Encode} from './native-decoder.mjs';
import {createHash} from 'node:crypto';
const AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const SYS='11111111111111111111111111111111',SOL='So11111111111111111111111111111111111111112',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',COMPUTE='ComputeBudget111111111111111111111111111111';
const safe=x=>Number.isSafeInteger(x)&&x>=0,raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n,key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
export function inspectAmmWsol(tx,{wallet,event,change,balance,cash,side,base,quote},roles,{lifecycle=false,split=false}={}){
 const fail=reason=>({qualified:false,reason,roles});
 const m=tx.meta,msg=tx.transaction.message,f=event.fields,buy=side==='buy',b=f.user_base_token_account,q=f.user_quote_token_account,pool=f.pool;
 if(event.program!=='pumpswap'||!['buy','sell'].includes(side)||event.name!==(buy?'BuyEvent':'SellEvent')||f.user!==wallet||!roles.assetAccountSigner||!roles.feePaidByAssetAccount||m.err!==null||!safe(m.fee)||!raw(base)||!raw(quote)||BigInt(base)<=0n||BigInt(quote)<=0n||![b,q,pool].every(key)||new Set([b,q,pool,wallet]).size!==4||change.accounts.length!==1||change.accounts[0].address!==b||balance.tokenEvidencePartial||!Array.isArray(balance.tokenDeltas))return fail('AMM_SCOPE');
 const keys=msg.accountKeys.map(k=>k.pubkey),at=k=>keys.indexOf(k);
 if(new Set(keys).size!==keys.length||!keys.includes(wallet)||keys[0]!==wallet||!msg.accountKeys.every(k=>typeof k.signer==='boolean')||!keys.every(key)||!Array.isArray(m.innerInstructions)||new Set(m.innerInstructions.map(g=>g.index)).size!==m.innerInstructions.length||m.innerInstructions.some(g=>!safe(g.index)||g.index>=msg.instructions.length||!Array.isArray(g.instructions))||m.preBalances.length!==keys.length||m.postBalances.length!==keys.length||![...m.preBalances,...m.postBalances].every(safe))return fail('AMM_ACCOUNT_EVIDENCE');
 const rows=(a,post)=> (post?m.postTokenBalances:m.preTokenBalances).filter(x=>x.accountIndex===at(a));
 const row=(a,post,mint,owner,program,decimals)=>{const r=rows(a,post);return r.length===1&&r[0].mint===mint&&r[0].owner===owner&&r[0].programId===program&&r[0].uiTokenAmount?.decimals===decimals&&raw(r[0].uiTokenAmount.amount)?r[0].uiTokenAmount.amount:null};
 const delta=a=>BigInt(m.postBalances[at(a)])-BigInt(m.preBalances[at(a)]);
 const bprogram=(rows(b,false)[0]??(lifecycle?rows(b,true)[0]:null))?.programId;
 if(![TOKEN,TOKEN22].includes(bprogram)||![b,q,pool].every(k=>at(k)>=0))return fail('AMM_BASE_ACCOUNT');
 let bp=row(b,false,change.mint,wallet,bprogram,change.decimals),ba=row(b,true,change.mint,wallet,bprogram,change.decimals);
 const baseOpen=lifecycle&&buy&&!rows(b,false).length&&m.preBalances[at(b)]===0&&delta(b)>0n,baseClose=lifecycle&&!buy&&!rows(b,true).length&&m.postBalances[at(b)]===0&&delta(b)<0n;
 if(baseOpen)bp='0';if(baseClose)ba='0';
 if(bp===null||ba===null||(!baseOpen&&!baseClose&&delta(b)!==0n)||bp!==f.user_base_token_reserves||BigInt(ba)-BigInt(bp)!==(buy?1n:-1n)*BigInt(base)||base!==(buy?f.base_amount_out:f.base_amount_in))return fail('AMM_BASE_BALANCE');
 const owned=new Set(balance.tokenDeltas.flatMap(t=>t.accounts.map(a=>a.address)));
 if(!owned.has(b)||[...owned].some(a=>at(a)<0||a!==q&&!(lifecycle&&a===b&&(baseOpen||baseClose))&&delta(a)!==0n)||balance.tokenDeltas.some(t=>t.mint!==change.mint&&t.mint!==SOL&&t.delta!=='0'||t.accounts.some(a=>a.address!==b&&a.address!==q&&a.preRaw!==a.postRaw)))return fail('AMM_OTHER_OWNED_MOVEMENT');
 const qp=row(q,false,SOL,wallet,TOKEN,9),qa=row(q,true,SOL,wallet,TOKEN,9),transient=rows(q,false).length===0&&rows(q,true).length===0;
 if(transient?(m.preBalances[at(q)]!==0||m.postBalances[at(q)]!==0||owned.has(q)):(qp===null||qa===null||!owned.has(q)||BigInt(qa)-BigInt(qp)!==delta(q)||qp!==f.user_quote_token_reserves))return fail('AMM_WSOL_BALANCE');
 const groups=new Map(m.innerInstructions.map(g=>[g.index,g.instructions])),roots=msg.instructions.map((ix,index)=>({ix,index})),venues=roots.filter(({ix,index})=>lifecycle?(ix.programId===AMM||groups.get(index)?.some(i=>i.programId===AMM&&i.stackHeight===2)):groups.get(index)?.[0]?.programId===AMM);
 if(venues.length!==1)return fail('AMM_SINGLE_NESTED_VENUE');
 const {ix:root,index:ri}=venues[0],original=groups.get(ri)??[],direct=lifecycle&&root.programId===AMM;
 const offset=direct?0:original.findIndex(i=>i.programId===AMM&&i.stackHeight===2),venue=direct?root:original[offset],xs=direct?[root,...original]:original.slice(offset),depth=direct?2:3;
 if(!venue||!key(root.programId)||(!direct&&[AMM,PUMP,SYS,ATA,TOKEN,TOKEN22,COMPUTE].includes(root.programId))||root.stackHeight!==1||venue.stackHeight!==(direct?1:2)||![wallet,b,q,pool,change.mint,SOL].every(k=>root.accounts?.includes(k)&&venue.accounts?.includes(k)))return fail('AMM_ROOT');
 if(lifecycle&&(direct?!transient||!original.length:!baseOpen||baseClose||transient||offset!==2))return fail('AMM_LIFECYCLE_SCOPE');
 const noInner=j=>!(groups.get(j)?.length),info=i=>i?.parsed?.info;
 const isAta=(i,account,mint,program)=>i.programId===ATA&&i.stackHeight===1&&['create','createIdempotent'].includes(i.parsed?.type)&&info(i)?.source===wallet&&info(i).wallet===wallet&&info(i).account===account&&info(i).mint===mint&&info(i).tokenProgram===program&&info(i).systemProgram===SYS;
 const isToken=(i,type,account,depth,program=TOKEN)=>i?.programId===program&&i.stackHeight===depth&&i.parsed?.type===type&&info(i)?.account===account;
 let nonce=false,nonceAccount=null,create=-1,close=-1,sync=-1,fund=-1,funding=0n,rent=0n,baseCheck=-1,external=0n;
 const externalTransfers=[],administrative=[];
 const derived=(z,account,program)=>z?.base===wallet&&z.owner===program&&z.space===165&&typeof z.seed==='string'&&Buffer.byteLength(z.seed)<=32&&base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(z.seed)).update(base58Decode(program)).digest())===account;
 const exactInit=(i,account,mint,program,d)=>isToken(i,'initializeAccount3',account,d,program)&&info(i).owner===wallet&&info(i).mint===mint;
 const skip=new Set();let baseLifecycle=null,seededQuote=false;
 if(split&&(!direct||buy||!transient||baseOpen||baseClose||ri!==2||roots.length!==4))return fail('AMM_SPLIT_SCOPE');
 if(lifecycle&&!direct){
  const [c,init]=original,z=info(c);
  if(c?.programId!==SYS||c.stackHeight!==2||c.parsed?.type!=='createAccountWithSeed'||z?.source!==wallet||z.newAccount!==b||!derived(z,b,bprogram)||!safe(z.lamports)||BigInt(z.lamports)!==delta(b)||!exactInit(init,b,change.mint,bprogram,2))return fail('AMM_NESTED_BASE_CREATE');
  baseLifecycle={type:'NESTED_SEEDED_BASE_CREATE',account:b,rentDeltaLamports:delta(b).toString()};
 }
 if(direct){
  const seeded=(account,mint,program)=>{
   const candidates=roots.filter(({ix:i,index:j})=>j<ri&&i.programId===SYS&&i.stackHeight===1&&i.parsed?.type==='allocateWithSeed'&&info(i)?.account===account);
   if(candidates.length!==1)return null;
   const {ix:i,index:j}=candidates[0],fundIx=msg.instructions[j-1],init=msg.instructions[j+1],z=info(fundIx);
   if(j<1||j+1>=ri||!derived(info(i),account,program)||fundIx?.programId!==SYS||fundIx.stackHeight!==1||fundIx.parsed?.type!=='transfer'||z?.source!==wallet||z.destination!==account||!safe(z.lamports)||z.lamports<=0||!exactInit(init,account,mint,program,1)||![j-1,j,j+1].every(k=>noInner(k)&&!skip.has(k)))return null;
   for(const k of [j-1,j,j+1])skip.add(k);
   return {index:j,lamports:BigInt(z.lamports)};
  };
  if(baseOpen){const v=seeded(b,change.mint,bprogram);if(!v||v.lamports!==delta(b))return fail('AMM_DIRECT_BASE_CREATE');baseLifecycle={type:'DIRECT_SEEDED_BASE_CREATE',account:b,rentDeltaLamports:delta(b).toString()}}
  if(baseClose){const c=roots.filter(({ix:i,index:j})=>j>ri&&isToken(i,'closeAccount',b,1,bprogram)&&info(i).owner===wallet&&info(i).destination===wallet&&noInner(j));if(c.length!==1)return fail('AMM_DIRECT_BASE_CLOSE');skip.add(c[0].index);baseLifecycle={type:'DIRECT_BASE_CLOSE',account:b,rentDeltaLamports:delta(b).toString()}}
  let v;
  if(split){
   const c=msg.instructions[0],init=msg.instructions[1],z=info(c);
   if(c?.programId!==SYS||c.stackHeight!==1||c.parsed?.type!=='createAccountWithSeed'||z?.source!==wallet||z.newAccount!==q||!derived(z,q,TOKEN)||!safe(z.lamports)||z.lamports<=0||!isToken(init,'initializeAccount',q,1)||info(init).owner!==wallet||info(init).mint!==SOL||info(init).rentSysvar!=='SysvarRent111111111111111111111111111111111'||!keys.includes(info(init).rentSysvar)||!noInner(0)||!noInner(1))return fail('AMM_SPLIT_QUOTE_CREATE');
   skip.add(0);skip.add(1);v={index:0,lamports:BigInt(z.lamports)};
  }else v=seeded(q,SOL,TOKEN);
  if(!v||!raw(f.user_quote_token_reserves)||v.lamports<=BigInt(f.user_quote_token_reserves))return fail('AMM_SEEDED_QUOTE_CREATE');
  seededQuote=true;create=v.index;funding=BigInt(f.user_quote_token_reserves);rent=v.lamports-funding;
 }
 if(baseLifecycle)administrative.push(baseLifecycle);
 for(const {ix:i,index:j} of roots){
  if(j===ri||skip.has(j))continue;
  const z=info(i);
  if(i.stackHeight!==1)return fail('AMM_OUTER_DEPTH');
  if(i.programId===COMPUTE&&noInner(j)&&!i.accounts?.length)continue;
  if(j===0&&i.programId===SYS&&i.parsed?.type==='advanceNonce'&&z?.nonceAuthority===wallet&&key(z.nonceAccount)&&at(z.nonceAccount)>=0&&z.nonceAccount!==wallet&&z.nonceAccount!==q&&!owned.has(z.nonceAccount)&&z.recentBlockhashesSysvar==='SysvarRecentB1ockHashes11111111111111111111'&&keys.includes(z.recentBlockhashesSysvar)&&noInner(j)&&m.preBalances[at(z.nonceAccount)]>0&&delta(z.nonceAccount)===0n&&!rows(z.nonceAccount,false).length&&!rows(z.nonceAccount,true).length){nonce=true;nonceAccount=z.nonceAccount;continue}
  if(isAta(i,b,change.mint,bprogram)&&i.parsed.type==='createIdempotent'&&buy&&baseCheck<0&&j<ri&&noInner(j)&&m.preBalances[at(b)]>0){baseCheck=j;administrative.push({type:'EXISTING_BASE_ATA_NO_FUNDING',account:b});continue}
  if(transient&&isAta(i,q,SOL,TOKEN)&&create<0&&j<ri){
   const c=groups.get(j)??[],v=info(c[1]);
   if(c.length!==4||c[0].programId!==TOKEN||c[0].stackHeight!==2||c[0].parsed?.type!=='getAccountDataSize'||info(c[0])?.mint!==SOL||c[1].programId!==SYS||c[1].stackHeight!==2||c[1].parsed?.type!=='createAccount'||v?.source!==wallet||v.newAccount!==q||v.owner!==TOKEN||v.space!==165||!safe(v.lamports)||v.lamports<=0||!isToken(c[2],'initializeImmutableOwner',q,2)||!isToken(c[3],'initializeAccount3',q,2)||info(c[3]).owner!==wallet||info(c[3]).mint!==SOL)return fail('AMM_WSOL_ATA_CREATE');
   create=j;rent=BigInt(v.lamports);continue;
  }
  if(transient&&isToken(i,'closeAccount',q,1)&&z.owner===wallet&&z.destination===wallet&&j>ri&&close<0&&noInner(j)){close=j;continue}
  if(transient&&!seededQuote&&buy&&isToken(i,'syncNative',q,1)&&sync<0&&j<ri&&noInner(j)){sync=j;continue}
  if(i.programId===SYS&&i.parsed?.type==='transfer'&&z?.source===wallet&&safe(z.lamports)&&z.lamports>0&&key(z.destination)&&at(z.destination)>=0&&noInner(j)){
   if(transient&&!seededQuote&&buy&&z.destination===q&&fund<0&&j<ri){fund=j;funding=BigInt(z.lamports);continue}
   if(z.destination===q||z.destination===wallet||z.destination===nonceAccount||owned.has(z.destination)||rows(z.destination,false).length||rows(z.destination,true).length||venue.accounts.includes(z.destination))return fail('AMM_EXTERNAL_DESTINATION');
   external+=BigInt(z.lamports);externalTransfers.push({destination:z.destination,lamports:String(z.lamports)});continue;
  }
  return fail('AMM_UNCLASSIFIED_OUTER');
 }
 if((!nonce&&!split)||transient&&(create<0||close<0||buy&&!seededQuote&&!(create<fund&&fund<sync&&sync<ri)||!raw(f.user_quote_token_reserves)||BigInt(f.user_quote_token_reserves)!==funding))return fail('AMM_WSOL_LIFECYCLE');
 if(transient)administrative.push({type:seededQuote?'TRANSIENT_WSOL_SEEDED_ROUND_TRIP':'TRANSIENT_WSOL_ATA_ROUND_TRIP',account:q,rentLamports:rent.toString(),fundingLamports:funding.toString(),create,close,fund,sync});
 const fields=['lp_fee','protocol_fee','coin_creator_fee','buyback_fee','cashback',buy?'user_quote_amount_in':'user_quote_amount_out',buy?'quote_amount_in':'quote_amount_out'];
 if(fields.some(k=>!raw(f[k]))||f.cashback!=='0'||quote!==f[buy?'quote_amount_in':'quote_amount_out'])return fail('AMM_EVENT_FEES');
 const fees=BigInt(f.lp_fee)+BigInt(f.protocol_fee)+BigInt(f.coin_creator_fee),gross=BigInt(quote),user=BigInt(f[buy?'user_quote_amount_in':'user_quote_amount_out']),buyback=BigInt(f.buyback_fee);
 let spend;
 if(buy){if(f.ix_name==='buy_v2'&&user===gross+fees)spend=user;else if(f.ix_name==='buy_exact_quote_in_v2'&&gross===user+fees)spend=gross;else return fail('AMM_BUY_VARIANT');}
 else {if(user!==gross-fees)return fail('AMM_SELL_EVENT_NET');spend=user}
 if(spend<=0n||buyback<=0n||buyback>BigInt(f.protocol_fee)||transient&&buy&&funding<spend)return fail('AMM_QUOTE_AMOUNT');
 const end=xs.at(-1),j=split?2:1;
 if(xs.length!==(split?8:5)||xs.slice(1).some(i=>i.stackHeight!==depth)||end.programId!==AMM||base58Decode(end.data)?.toString('hex')!=='e445a52e51cb9a1d'+event.payload||!Array.isArray(end.accounts)||end.accounts.some(k=>k===wallet||owned.has(k)||k===q))return fail('AMM_EVENT_CPI');
 if(split){
  const feeIx=xs[1],data=base58Decode(feeIx.data);
  if(feeIx.programId!=='pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ'||feeIx.parsed!==undefined||!data||data.length!==57||data.subarray(0,8).toString('hex')!=='9aed8a5ca202a2bb'||!Array.isArray(feeIx.accounts)||feeIx.accounts.length!==2||feeIx.accounts[0]!=='5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx'||feeIx.accounts[1]!==AMM||feeIx.accounts.some(k=>!venue.accounts.includes(k)||!keys.includes(k)||msg.accountKeys[at(k)].writable!==false||delta(k)!==0n))return fail('AMM_SPLIT_FEE_CPI');
 }
 const transfer=(i,program,mint,decimals)=>i.programId===program&&i.parsed?.type==='transferChecked'&&info(i)?.mint===mint&&info(i).tokenAmount?.decimals===decimals&&raw(info(i).tokenAmount.amount)&&BigInt(info(i).tokenAmount.amount)>0n&&[info(i).source,info(i).destination,info(i).authority].every(k=>key(k)&&keys.includes(k)&&venue.accounts.includes(k));
 if(!transfer(xs[j],bprogram,change.mint,change.decimals)||!transfer(xs[j+1],TOKEN,SOL,9)||!transfer(xs[j+2],TOKEN,SOL,9))return fail('AMM_TRANSFER_PROOF');
 const bt=info(xs[j]),qt=info(xs[j+1]),ft=info(xs[j+2]),bv=buy?bt.source:bt.destination,qv=buy?qt.destination:qt.source,fr=ft.destination;
 if((buy?bt.destination:bt.source)!==b||bt.authority!==(buy?pool:wallet)||bt.tokenAmount.amount!==base||(buy?qt.source:qt.destination)!==q||qt.authority!==(buy?wallet:pool)||ft.authority!==(buy?wallet:pool)||ft.source!==(buy?q:qv)||BigInt(qt.tokenAmount.amount)!==(buy?spend-buyback:spend)||BigInt(ft.tokenAmount.amount)!==(split?BigInt(f.protocol_fee)-buyback:buyback)||new Set([b,q,bv,qv,fr,wallet]).size!==6||[bv,qv,fr].some(a=>owned.has(a)))return fail('AMM_TRANSFER_DIRECTION');
 const diff=(a,mint,owner,program,decimals)=>{const x=row(a,false,mint,owner,program,decimals),y=row(a,true,mint,owner,program,decimals);return x===null||y===null?null:BigInt(y)-BigInt(x)};
 const frOwner=rows(fr,false)[0]?.owner;
 let poolQuoteDelta=buy?spend-buyback:-spend-buyback,firstFee=buyback,splitProof=null;
 if(split){
  if(!transfer(xs[j+3],TOKEN,SOL,9)||!transfer(xs[j+4],TOKEN,SOL,9))return fail('AMM_SPLIT_TRANSFER');
  const cr=info(xs[j+3]),br=info(xs[j+4]),creator=BigInt(f.coin_creator_fee),protocol=BigInt(f.protocol_fee)-buyback;
  if(fr!==f.protocol_fee_recipient_token_account||frOwner!==f.protocol_fee_recipient||protocol<=0n||creator<=0n||new Set([b,q,bv,qv,fr,wallet,cr.destination,br.destination]).size!==8)return fail('AMM_SPLIT_RECIPIENT');
  for(const [v,amount] of [[cr,creator],[br,buyback]]){const recipient=rows(v.destination,false)[0]?.owner;if(v.source!==qv||v.authority!==pool||BigInt(v.tokenAmount.amount)!==amount||!key(recipient)||recipient===wallet||owned.has(v.destination)||diff(v.destination,SOL,recipient,TOKEN,9)!==amount||delta(v.destination)!==amount)return fail('AMM_SPLIT_FEE_BALANCE')}
  firstFee=protocol;poolQuoteDelta=-spend-protocol-creator-buyback;
  splitProof={protocolTransferLamports:protocol.toString(),creatorTransferLamports:creator.toString(),buybackTransferLamports:buyback.toString(),protocolAccount:fr,creatorFeeAccount:cr.destination,buybackAccount:br.destination};
 }
 if(!key(frOwner)||frOwner===wallet||diff(bv,change.mint,pool,bprogram,change.decimals)!==(buy?-1n:1n)*BigInt(base)||diff(qv,SOL,pool,TOKEN,9)!==poolQuoteDelta||diff(fr,SOL,frOwner,TOKEN,9)!==firstFee||delta(qv)!==poolQuoteDelta||delta(fr)!==firstFee||row(bv,false,change.mint,pool,bprogram,change.decimals)!==f.pool_base_token_reserves||row(qv,false,SOL,pool,TOKEN,9)!==f.pool_quote_token_reserves)return fail('AMM_COUNTERPARTY_BALANCE');
 const expected=(buy?-spend:spend)-BigInt(m.fee)-external;
 if(!transient&&delta(q)!==(buy?-spend:spend)||BigInt(cash)!==expected||delta(wallet)+(transient?0n:delta(q))+(baseLifecycle?delta(b):0n)!==expected||!buy&&expected<=0n)return fail('AMM_CASH_CONSERVATION');
 const invokes=(m.logMessages??[]).map(l=>typeof l==='string'?l.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/):null).filter(Boolean);
 const expectedInvokes=roots.flatMap(({ix,index})=>[[ix.programId,1],...(groups.get(index)??[]).map(i=>[i.programId,i.stackHeight])]);
 if(invokes.length!==expectedInvokes.length||expectedInvokes.some(([p,d],i)=>invokes[i][1]!==p||Number(invokes[i][2])!==d))return fail('AMM_LOG_INSTRUCTION_MISMATCH');
 const reason='EXACT_NESTED_AMM_WSOL_'+side.toUpperCase()+(external>0n?'_WITH_OUTFLOWS':'');
 return {qualified:true,reason,roles,executor:direct?null:root.programId,rootIndex:ri,venueProgram:AMM,ammResearch:true,...(lifecycle?{ammLifecycleResearch:true}:{}),...(split?{ammSplitResearch:true}:{}),administrative,externalTransfers,externalTransferLamports:external.toString(),eventFeeReconciliation:{variant:buy?f.ix_name:'sell',quoteAccount:q,quoteAccountMode:seededQuote?'TRANSIENT_SEEDED':transient?'TRANSIENT_ATA':'PERSISTENT',...(baseLifecycle?{baseLifecycle}: {}),...(splitProof?{splitFeeTransfers:splitProof}:{}),grossEventQuoteLamports:quote,userEventQuoteLamports:user.toString(),venueCashLamports:spend.toString(),buybackTransferLamports:buyback.toString(),networkFeeLamports:String(m.fee),explicitExternalLamports:external.toString(),expectedCashLamports:expected.toString(),rentLamports:rent.toString(),fundedWsolLamports:funding.toString()},participantNetworkFeeLamports:String(m.fee),thirdPartyNetworkFeeLamports:'0',assetAccountCashFlowLamports:cash,externalEconomicCostsVerified:false,commonOwnershipVerified:false};
}
