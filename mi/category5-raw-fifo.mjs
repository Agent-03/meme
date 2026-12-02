// Category 5: exact raw conditional FIFO, separated by quote; no lifetime or net P&L claims.
export function rawFifo(rows,marks={},asOfMs=0){
 const groups=new Map(),outcomes=[],positions=[],byQuote={};
 const add=(k)=>byQuote[k]??={matched:0,unmatched:0,ambiguousGroups:0,cost:0n,proceeds:0n,openBasis:0n,markedBasis:0n,markedValue:0n,markedPositions:0,wins:0,losses:0,ties:0};
 for(const r of rows){const k=JSON.stringify([r.mint,r.quoteSymbol]);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
 for(const [k,rs] of groups){
  const [mint,quote]=JSON.parse(k),a=add(quote);
  rs.sort((x,y)=>x.slot-y.slot||x.eventKey.localeCompare(y.eventKey));
  if(new Set(rs.map(x=>x.slot)).size!==rs.length){a.ambiguousGroups++;positions.push({mint,quote,status:"AMBIGUOUS_SLOT_ORDER"});continue;}
  let lots=[],head=0,qty=0n,unknown=0n,matched=0,reset=0;
  for(const r of rs){
   const n=BigInt(r.baseRaw),v=BigInt(r.quoteRaw);
   if(r.side==="buy"){lots.push({n,v,at:r.chainAt});qty+=n;continue;}
   if(n>qty){unknown+=n;a.unmatched++;lots=[];head=0;qty=0n;reset++;continue;}
   let left=n,cost=0n,age=0n,validAge=true;
   while(left>0n){const l=lots[head],take=left<l.n?left:l.n,part=l.v*take/l.n;cost+=part;l.v-=part;l.n-=take;left-=take;qty-=take;if(r.chainAt<l.at)validAge=false;else age+=take*BigInt(r.chainAt-l.at);if(l.n===0n)head++;}
   const pnl=v-cost;a.matched++;matched++;a.cost+=cost;a.proceeds+=v;if(pnl>0n)a.wins++;else if(pnl<0n)a.losses++;else a.ties++;
   outcomes.push({mint,quote,slot:r.slot,eventKey:r.eventKey,costRaw:String(cost),proceedsRaw:String(v),pnlRaw:String(pnl),holdingMs:validAge?String(age/n):null});
  }
  const basis=lots.slice(head).reduce((n,l)=>n+l.v,0n);a.openBasis+=basis;
  const mark=marks[k],fresh=mark&&mark.chainAt<=asOfMs&&mark.receivedAt<=asOfMs&&asOfMs-mark.chainAt<=120000&&asOfMs-mark.receivedAt<=120000&&!mark.ambiguous;
  const value=qty>0n&&fresh?qty*BigInt(mark.quoteRaw)/BigInt(mark.baseRaw):null;
  if(value!==null){a.markedBasis+=basis;a.markedValue+=value;a.markedPositions++;}
  positions.push({mint,quote,status:"CONDITIONAL_OBSERVED_TRADE_LOTS",remainingRaw:String(qty),openBasisRaw:String(basis),unmatchedDisposalRaw:String(unknown),resets:reset,matchedSales:matched,markedValueRaw:value===null?null:String(value),unrealizedRaw:value===null?null:String(value-basis),markEventKey:value===null?null:mark.eventKey});
 }
 return {byQuote:Object.fromEntries(Object.entries(byQuote).map(([q,a])=>[q,{...Object.fromEntries(Object.entries(a).map(([k,v])=>[k,typeof v==="bigint"?String(v):v])),matchedPnlRaw:a.matched?String(a.proceeds-a.cost):null,markedUnrealizedRaw:a.markedPositions?String(a.markedValue-a.markedBasis):null}])),positions,outcomes,inventoryVerified:false,netProfitVerified:false};
}
