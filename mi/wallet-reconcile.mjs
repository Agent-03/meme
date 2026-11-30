// Raw confirmed transaction reconciliation. Net account changes are not
// automatically attributable to a particular swap, even for one token.
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const raw=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
export function reconcileTransaction(tx,{signature,slot,wallet}){
 const m=tx?.meta,msg=tx?.transaction?.message;
 if(!m||m.err!==null||!msg||tx.transaction.signatures?.[0]!==signature||
 !Number.isSafeInteger(slot)||tx.slot!==undefined&&tx.slot!==slot||!key(wallet))return null;
 const keys=msg.accountKeys?.map(k=>typeof k==='string'?k:k?.pubkey);
 if(!Array.isArray(keys)||keys.some(k=>!key(k))||new Set(keys).size!==keys.length)return null;
 const i=keys.indexOf(wallet),pre=m.preBalances,post=m.postBalances;
 if(!Array.isArray(pre)||!Array.isArray(post)||pre.length!==keys.length||post.length!==keys.length)return null;
 const fee=safe(m.fee)?String(m.fee):null;
 const delta=i>=0&&safe(pre[i])&&safe(post[i])?BigInt(post[i])-BigInt(pre[i]):null;
 const feePayer=keys[0]===wallet;
 const groups=new Map(),issues=[];
 const sides=[m.preTokenBalances,m.postTokenBalances];
 if(sides.some(s=>!Array.isArray(s)))issues.push('TOKEN_BALANCE_ARRAY_MISSING');
 else for(let side=0;side<2;side++)for(const b of sides[side]){
  if(!Number.isInteger(b.accountIndex)||b.accountIndex<0||b.accountIndex>=keys.length||!key(b.mint)||!raw(b.uiTokenAmount?.amount)||!Number.isInteger(b.uiTokenAmount?.decimals)||b.uiTokenAmount.decimals<0||b.uiTokenAmount.decimals>18){issues.push('INVALID_TOKEN_BALANCE');continue}
  const id=b.accountIndex;
  const g=groups.get(id)||[null,null];
  if(g[side])issues.push('DUPLICATE_TOKEN_BALANCE');
  g[side]=b;groups.set(id,g);
 }
 const tokens=new Map();
 for(const [idx,[a,b]] of groups){
  if(a?.owner!==wallet&&b?.owner!==wallet)continue;
  if((a&&!key(a.owner))||(b&&!key(b.owner))||a&&b&&(a.mint!==b.mint||a.owner!==b.owner||a.uiTokenAmount.decimals!==b.uiTokenAmount.decimals)){
   issues.push('TOKEN_OWNERSHIP_OR_MINT_CHANGED');continue;
  }
  // A missing balance row is not automatically zero. Require evidence of
  // account creation or closure before interpreting an absent side.
  if(!a&&pre[idx]!==0||!b&&post[idx]!==0){issues.push('MISSING_TOKEN_BALANCE_SIDE');continue}
  const x=a||b, mint=x.mint,decimals=x.uiTokenAmount.decimals;
  const value=BigInt(b?.uiTokenAmount.amount??'0')-BigInt(a?.uiTokenAmount.amount??'0');
  const current=tokens.get(mint)||{mint,decimals,delta:0n,accounts:[]};
  if(current.decimals!==decimals){issues.push('DECIMAL_CONFLICT');continue}
  current.delta+=value;current.accounts.push({address:keys[idx],preRaw:a?.uiTokenAmount.amount??'0',postRaw:b?.uiTokenAmount.amount??'0'});tokens.set(mint,current);
 }
 if(i<0&&!tokens.size)return null;
 return {wallet,signature,slot,status:'CONFIRMED_ACCOUNT_DELTAS',coverageComplete:false,
  walletNativeLamportDelta:delta?.toString()??null,nativePreLamports:i>=0&&safe(pre[i])?String(pre[i]):null,nativePostLamports:i>=0&&safe(post[i])?String(post[i]):null,feePayer,networkFeeLamports:feePayer?fee:null,
  nativeDeltaExcludingNetworkFee:delta!==null&&(!feePayer||fee!==null)?(delta+(feePayer?BigInt(fee):0n)).toString():null,
  tokenDeltas:[...tokens.values()].map(t=>({...t,delta:t.delta.toString()})),issues:[...new Set(issues)],
  tokenEvidencePartial:issues.length>0||sides.some(s=>!Array.isArray(s)||s.some(x=>!key(x.owner))),
  tradeSpendVerified:false,netProfitVerified:false,
  note:'Confirmed transaction-wide account changes. Rent, transfers, wrapped SOL, other swaps and tips may contribute; not per-swap spend or net P&L.'};
}
