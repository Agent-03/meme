// Transaction-local token flow evidence. No strategy, beneficial ownership,
// venue pricing, complete wallet coverage, or inventory admission inferred.
import {base58Decode} from './native-decoder.mjs';
const SOL='So11111111111111111111111111111111111111112',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
export function transactionFlow(tx,wallet,r,decoded,observed){
 const m=tx.meta,msg=tx.transaction.message,fail=(reason,extra={})=>({classification:'FLOW_UNRESOLVED',reason,...extra});
 if(m.err!==null||r.balance?.tokenEvidencePartial!==false||decoded.rejected||decoded.truncated||decoded.failedInvocation||!Array.isArray(m.innerInstructions)||!Array.isArray(m.preTokenBalances)||!Array.isArray(m.postTokenBalances))return fail('INCOMPLETE_EVIDENCE');
 const keys=msg.accountKeys.map(k=>k.pubkey),wi=keys.indexOf(wallet);
 if(wi<0||new Set(keys).size!==keys.length||m.preBalances.length!==keys.length||m.postBalances.length!==keys.length||![...m.preBalances,...m.postBalances].every(safe)||!safe(m.fee))return fail('INVALID_BALANCE_ARRAYS');
 const pre=new Map(),post=new Map();
 for(const [list,map] of [[m.preTokenBalances,pre],[m.postTokenBalances,post]])for(const b of list){
  const a=keys[b.accountIndex];
  if(!a||map.has(a)||!key(b.owner)||!key(b.mint)||![TOKEN,TOKEN22].includes(b.programId)||!raw(b.uiTokenAmount?.amount)||!safe(b.uiTokenAmount.decimals))return fail('TOKEN_ROW_INVALID');
  map.set(a,{owner:b.owner,mint:b.mint,program:b.programId,decimals:b.uiTokenAmount.decimals,amount:b.uiTokenAmount.amount});
 }
 const stable=new Map(),owned=new Map();
 for(const a of new Set([...pre.keys(),...post.keys()])){
  const x=pre.get(a),y=post.get(a);
  if(x&&y&&['owner','mint','program','decimals'].every(k=>x[k]===y[k]))stable.set(a,{...x,preRaw:x.amount,postRaw:y.amount,delta:BigInt(y.amount)-BigInt(x.amount)});
  if(x?.owner===wallet||y?.owner===wallet){if(!stable.has(a))return fail('OWNED_ACCOUNT_LIFECYCLE');owned.set(a,stable.get(a));}
 }
 if(!owned.size)return fail('NO_OWNED_TOKEN_ROWS');
 const reported=new Map((r.balance.tokenDeltas??[]).flatMap(t=>t.accounts.map(a=>[a.address,{mint:t.mint,decimals:t.decimals,preRaw:a.preRaw,postRaw:a.postRaw}])));
 if(reported.size!==owned.size||[...owned].some(([a,b])=>!reported.has(a)||['mint','decimals','preRaw','postRaw'].some(k=>reported.get(a)[k]!==b[k])))return fail('OWNED_ROW_RECONCILIATION');
 const lamportDelta=a=>BigInt(m.postBalances[keys.indexOf(a)])-BigInt(m.preBalances[keys.indexOf(a)]);
 const native=lamportDelta(wallet),combined=native+[...owned.keys()].reduce((n,a)=>n+lamportDelta(a),0n);
 const signed=msg.accountKeys[wi].signer===true,payer=wi===0,nonNativeFlat=[...owned.values()].filter(b=>b.mint!==SOL).every(b=>b.delta===0n);
 const allFlat=[...owned.values()].every(b=>b.delta===0n),rentUnchanged=[...owned].every(([a,b])=>lamportDelta(a)===(b.mint===SOL?b.delta:0n));
 const residual={signed,payer,nativeLamportDelta:native.toString(),combinedLamportDelta:combined.toString(),wsolDeltaRaw:[...owned.values()].filter(b=>b.mint===SOL).reduce((n,b)=>n+b.delta,0n).toString(),nonNativeFlat,allFlat,rentUnchanged,networkFeeLamports:payer?String(m.fee):null};
 const groups=new Map();
 for(const g of m.innerInstructions){if(!safe(g.index)||g.index>=msg.instructions.length||groups.has(g.index)||!Array.isArray(g.instructions))return fail('INNER_GROUP_INVALID',{residual});groups.set(g.index,g.instructions)}
 const nodes=[];
 for(const [outer,ix] of msg.instructions.entries()){
  if(ix.stackHeight!==1)return fail('OUTER_DEPTH',{residual});
  const root={ix,outer,child:-1,parent:null,order:nodes.length};nodes.push(root);const stack=[root];
  for(const [child,i] of (groups.get(outer)??[]).entries()){
   const depth=i.stackHeight;
   if(!Number.isInteger(depth)||depth<2||depth>stack.length+1)return fail('INNER_DEPTH',{residual});
   stack.length=depth-1;const n={ix:i,outer,child,parent:stack.at(-1),order:nodes.length};nodes.push(n);stack.push(n);
  }
 }
 const ledger=new Map(),legs=[],unresolved=[];
 for(const n of nodes){
  const i=n.ix;if(![TOKEN,TOKEN22].includes(i.programId))continue;
  const z=i.parsed?.info??{},type=i.parsed?.type;
  const touched=[...Object.values(z).filter(v=>typeof v==='string'),...(i.accounts??[])].filter(a=>owned.has(a));
  if(!['transfer','transferChecked'].includes(type)){if(touched.length)unresolved.push({order:n.order,reason:'OWNED_TOKEN_NON_TRANSFER',type:type??null});continue}
  const src=stable.get(z.source),dst=stable.get(z.destination),amount=type==='transferChecked'?z.tokenAmount?.amount:z.amount;
  if(!src||!dst||z.source===z.destination||src.mint!==dst.mint||src.program!==i.programId||dst.program!==i.programId||src.decimals!==dst.decimals||!raw(amount)||BigInt(amount)<=0n||(type==='transferChecked'&&(z.mint!==src.mint||z.tokenAmount?.decimals!==src.decimals))){
   if(touched.length)unresolved.push({order:n.order,reason:'TRANSFER_ENDPOINT_UNPROVEN',type});continue;
  }
  const authority=z.authority??(Array.isArray(z.signers)&&z.signers.length===1&&z.signers[0]===z.multisigAuthority?z.multisigAuthority:null);
  const value=BigInt(amount);ledger.set(z.source,(ledger.get(z.source)??0n)-value);ledger.set(z.destination,(ledger.get(z.destination)??0n)+value);
  legs.push({order:n.order,outer:n.outer,child:n.child,parentOrder:n.parent?.order??null,parentProgram:n.parent?.ix.programId??null,source:z.source,destination:z.destination,sourceOwner:src.owner,destinationOwner:dst.owner,mint:src.mint,decimals:src.decimals,amount,authority,authorityField:z.authority?'authority':'multisigAuthority',encoding:type,ownedTouch:owned.has(z.source)||owned.has(z.destination)});
 }
 const ownLegs=legs.filter(l=>l.ownedTouch);
 const mismatches=[...owned].filter(([a,b])=>(ledger.get(a)??0n)!==b.delta).map(([a,b])=>({account:a,mint:b.mint,observedDeltaRaw:b.delta.toString(),transferDeltaRaw:(ledger.get(a)??0n).toString()}));
 const endpoints=new Set(ownLegs.flatMap(l=>[l.source,l.destination]));
 const endpointMismatches=[...endpoints].filter(a=>(ledger.get(a)??0n)!==stable.get(a).delta).map(a=>({account:a,mint:stable.get(a).mint,observedDeltaRaw:stable.get(a).delta.toString(),transferDeltaRaw:(ledger.get(a)??0n).toString()}));
 const common={residual,ownedTransferCount:ownLegs.length,ownedTransfers:ownLegs,unresolved,mismatches,endpointMismatches,netProfitVerified:false};
 if(signed&&nonNativeFlat&&rentUnchanged&&combined>0n)return {...common,classification:'SIGNED_POSITIVE_SOL_EQUIVALENT_RESIDUAL',reason:'BALANCE_OBSERVATION_ONLY',transferReconciled:!unresolved.length&&!mismatches.length&&!endpointMismatches.length};
 if(signed||payer||!allFlat||native!==0n||!rentUnchanged||unresolved.length||mismatches.length||endpointMismatches.length)return fail('NOT_EXACT_FLAT_INTERMEDIARY',common);
 const events=decoded.events.filter(e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name));
 if(events.length!==1||observed.length!==1)return fail('NOT_SINGLE_CANONICAL_EVENT',common);
 const e=events[0],f=e.fields,o=observed[0],buy=e.name==='BuyEvent',b=f.user_base_token_account,q=f.user_quote_token_account;
 if(e.program!=='pumpswap'||!['BuyEvent','SellEvent'].includes(e.name)||f.user!==wallet||o.program!=='pumpswap'||o.payload!==e.payload||o.side!==(buy?'buy':'sell')||o.quoteSymbol!=='SOL'||owned.get(b)?.mint!==o.mint||owned.get(q)?.mint!==SOL||b===q)return fail('EVENT_BINDING',common);
 const base=buy?f.base_amount_out:f.base_amount_in,quote=buy?f.quote_amount_in:f.quote_amount_out,user=buy?f.user_quote_amount_in:f.user_quote_amount_out;
 if(![base,quote,user,f.lp_fee,f.protocol_fee,f.coin_creator_fee,f.buyback_fee].every(raw)||o.baseRaw!==base||o.quoteRaw!==quote||f.cashback!=='0')return fail('EVENT_QUANTITY',common);
 const fees=BigInt(f.lp_fee)+BigInt(f.protocol_fee)+BigInt(f.coin_creator_fee),gross=BigInt(quote),u=BigInt(user);
 let spend;if(buy&&f.ix_name==='buy_exact_quote_in_v2'&&gross===u+fees)spend=gross;else if(buy&&f.ix_name==='buy_v2'&&u===gross+fees)spend=u;else if(!buy&&u===gross-fees)spend=u;else return fail('QUOTE_VARIANT',common);
 if(spend<=0n)return fail('QUOTE_NONPOSITIVE',common);
 const cpis=nodes.filter(n=>n.ix.programId===AMM&&n.parent?.ix.programId===AMM&&typeof n.ix.data==='string'&&base58Decode(n.ix.data)?.toString('hex')==='e445a52e51cb9a1d'+e.payload);
 if(cpis.length!==1)return fail('EVENT_CPI',common);
 const venue=cpis[0].parent;
 if(!venue.parent||venue.parent.ix.programId===AMM||![wallet,b,q,f.pool].every(a=>venue.ix.accounts?.includes(a)))return fail('VENUE_SCOPE',common);
 const bl=ownLegs.filter(l=>l.source===b||l.destination===b),ql=ownLegs.filter(l=>l.source===q||l.destination===q),inside=l=>l.parentOrder===venue.order;
 const incoming=(l,a)=>l.destination===a,outgoing=(l,a)=>l.source===a;
 const sum=ls=>ls.reduce((n,l)=>n+BigInt(l.amount),0n);
 const bIn=bl.filter(l=>incoming(l,b)),bOut=bl.filter(l=>outgoing(l,b)),qIn=ql.filter(l=>incoming(l,q)),qOut=ql.filter(l=>outgoing(l,q));
 if(bIn.length!==1||bOut.length!==1||sum(bIn)!==BigInt(base)||sum(bOut)!==BigInt(base)||sum(qIn)!==spend||sum(qOut)!==spend||!qIn.length||!qOut.length||ownLegs.some(l=>owned.has(l.source)&&l.authority!==wallet||owned.has(l.source)&&owned.has(l.destination)))return fail('ROUTE_LEG_QUANTITY_OR_AUTHORITY',common);
 if(buy?(!inside(bIn[0])||inside(bOut[0])||qIn.some(inside)||qOut.some(l=>!inside(l))||qIn.some(l=>l.order>=venue.order)||bOut[0].order<=cpis[0].order):(!inside(bOut[0])||inside(bIn[0])||qIn.some(l=>!inside(l))||qOut.some(inside)||bIn[0].order>=venue.order||qOut.some(l=>l.order<=cpis[0].order)))return fail('ROUTE_ORDER',common);
 const other=[...owned.keys()].filter(a=>a!==b&&a!==q&&ownLegs.some(l=>l.source===a||l.destination===a));
 for(const a of other){const ls=ownLegs.filter(l=>l.source===a||l.destination===a),ins=ls.filter(l=>incoming(l,a)),outs=ls.filter(l=>outgoing(l,a));if(ins.length!==1||outs.length!==1||ins[0].order>=outs[0].order||sum(ins)!==sum(outs))return fail('ADDITIONAL_ASSET_FLOW',common);}
 return {...common,classification:'EXACT_FLAT_INTERMEDIARY_FLOW',reason:'TOKEN_TRANSFERS_AND_ENDPOINT_DELTAS_RECONCILED',side:o.side,baseRaw:base,intermediateWsolRaw:spend.toString(),venueProgram:AMM,venueOrder:venue.order,otherAssetAccounts:other,beneficialOwnershipVerified:false,routePriceVerified:false};
}
