// Transaction-specific pass-through evidence. No global address role, ownership
// inference, end-user attribution, or inventory qualification.
import {base58Decode} from './native-decoder.mjs';
const SOL='So11111111111111111111111111111111111111112',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',TOKEN22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x)&&BigInt(x)<=18446744073709551615n;
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
export function passThroughSell(tx,wallet,r,decoded,observed){
 const m=tx.meta,msg=tx.transaction.message;
 if(m.err!==null||r.trade||r.balance?.tokenEvidencePartial!==false||r.balance.walletNativeLamportDelta!=='0'||r.walletAndTouchedTokenAccountsLamportDelta!=='0'||msg.accountKeys[0]?.pubkey===wallet||msg.accountKeys.some(k=>k.pubkey===wallet&&k.signer)||decoded.rejected||decoded.truncated||decoded.failedInvocation||observed.length!==1)return null;
 const events=decoded.events.filter(e=>e.program==='pumpfun'&&e.name==='TradeEvent'||e.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(e.name));
 const e=events[0],o=observed[0],f=e?.fields;
 if(events.length!==1||e.program!=='pumpswap'||e.name!=='SellEvent'||f.user!==wallet||o.program!=='pumpswap'||o.side!=='sell'||o.quoteSymbol!=='SOL'||o.payload!==e.payload||o.baseRaw!==f.base_amount_in||o.quoteRaw!==f.quote_amount_out||!raw(f.base_amount_in)||!raw(f.user_quote_amount_out)||BigInt(f.base_amount_in)<=0n||BigInt(f.user_quote_amount_out)<=0n)return null;
 const keys=msg.accountKeys.map(k=>k.pubkey),owned=new Map();
 for(const t of r.balance.tokenDeltas)for(const a of t.accounts){
  const idx=keys.indexOf(a.address),pre=m.preTokenBalances.filter(b=>b.accountIndex===idx),post=m.postTokenBalances.filter(b=>b.accountIndex===idx);
  if(idx<0||owned.has(a.address)||!raw(a.preRaw)||a.preRaw!==a.postRaw||m.preBalances[idx]!==m.postBalances[idx]||pre.length!==1||post.length!==1||![TOKEN,TOKEN22].includes(pre[0].programId)||post[0].programId!==pre[0].programId||[pre[0],post[0]].some(b=>b.owner!==wallet||b.mint!==t.mint||b.uiTokenAmount?.amount!==a.preRaw||b.uiTokenAmount?.decimals!==t.decimals))return null;
  owned.set(a.address,{mint:t.mint,program:pre[0].programId,decimals:t.decimals,net:0n});
 }
 const base=owned.get(f.user_base_token_account),quote=owned.get(f.user_quote_token_account);
 if(!base||!quote||base.mint!==o.mint||quote.mint!==SOL||base===quote||base.mint===SOL)return null;
 if(!Array.isArray(m.innerInstructions)||new Set(m.innerInstructions.map(g=>g.index)).size!==m.innerInstructions.length)return null;
 const groups=new Map(m.innerInstructions.map(g=>[g.index,g.instructions]));
 const all=[],venues=[];
 for(const [outer,ix] of msg.instructions.entries()){
  all.push({ix,outer,child:-1,parent:null});
  const nested=groups.get(outer)??[];let active=null;
  for(const [child,i] of nested.entries()){
   if(i.stackHeight===2){active={ix:i,outer,child};if(i.programId===AMM)venues.push(active)}
   if(!active||![2,3].includes(i.stackHeight))return null;
   all.push({ix:i,outer,child,parent:active});
  }
 }
 if(venues.length!==1)return null;
 const v=venues[0],root=msg.instructions[v.outer];
 if(!key(root.programId)||root.programId===AMM||!root.accounts?.includes(wallet)||![wallet,f.user_base_token_account,f.user_quote_token_account].every(a=>v.ix.accounts?.includes(a)))return null;
 const venueEvents=all.filter(x=>x.parent===v&&x.ix.stackHeight===3&&x.ix.programId===AMM);
 if(venueEvents.length!==1||base58Decode(venueEvents[0].ix.data)?.toString('hex')!=='e445a52e51cb9a1d'+e.payload)return null;
 const legs=[];
 for(const x of all){
  const i=x.ix,info=i.parsed?.info;
  if(![TOKEN,TOKEN22].includes(i.programId))continue;
  const touched=[...Object.values(info??{}),...(i.accounts??[])].filter(a=>owned.has(a));
  if(!touched.length)continue;
  if(i.parsed?.type!=='transferChecked'||!raw(info?.tokenAmount?.amount)||BigInt(info.tokenAmount.amount)<=0n)return null;
  const src=owned.get(info.source),dst=owned.get(info.destination);
  if(!src&&!dst||src&&dst||!key(info.source)||!key(info.destination))return null;
  const a=src??dst;
  if(a.mint!==info.mint||a.program!==i.programId||a.decimals!==info.tokenAmount.decimals||src&&info.authority!==wallet)return null;
  const amount=BigInt(info.tokenAmount.amount);a.net+=(src?-amount:amount);
  legs.push({account:src?info.source:info.destination,direction:src?'OUT':'IN',mint:a.mint,amount:amount.toString(),outer:x.outer,child:x.child,parentProgram:x.parent?.ix.programId??null,venue:x.parent===v&&i.stackHeight===3});
 }
 if([...owned.values()].some(a=>a.net!==0n))return null;
 const b=legs.filter(l=>l.account===f.user_base_token_account),q=legs.filter(l=>l.account===f.user_quote_token_account);
 const exact=(l,d,amount,venue)=>l.direction===d&&l.amount===amount&&l.venue===venue&&l.outer===v.outer;
 if(b.length!==2||q.length!==2||!exact(b[0],'IN',f.base_amount_in,false)||!exact(b[1],'OUT',f.base_amount_in,true)||!exact(q[0],'IN',f.user_quote_amount_out,true)||!exact(q[1],'OUT',f.user_quote_amount_out,false)||b[0].child>=v.child||q[1].child<=q[0].child||q[1].parentProgram===AMM||q[1].parentProgram===root.programId||!key(q[1].parentProgram))return null;
 return {role:'OBSERVED_PASS_THROUGH_SELL_LEG',executor:root.programId,nextProgram:q[1].parentProgram,baseMint:base.mint,baseRaw:f.base_amount_in,intermediateWsolRaw:f.user_quote_amount_out,legs,allTouchedOwnedBalancesUnchanged:true,independentTraderVerified:false,beneficialOwnershipVerified:false,netProfitVerified:false};
}
