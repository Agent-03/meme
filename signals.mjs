const clamp=(x,min=0,max=100)=>Math.max(min,Math.min(max,x));
export function scoreEvidence(events=[],now=Date.now()){
 const seen=new Map();
 for(const e of events){if(e?.verified!==true||e.independent!==true||!Number.isFinite(e.observedAt)||e.observedAt>now||now-e.observedAt>3600000||!/^https:\/\//.test(e.url||''))continue;seen.set(e.source+':'+e.id,e);}
 const valid=[...seen.values()], sources=new Set(valid.map(e=>e.source)),fresh=valid.filter(e=>now-e.observedAt<=300000);
 const score=clamp(Math.round(Math.min(50,fresh.length*10)+Math.min(30,sources.size*15)+Math.min(20,valid.reduce((n,e)=>n+Math.min(5,Math.log1p(e.engagement||0)),0))));
 const confidence=clamp(Math.min(60,valid.length*15)+Math.min(40,sources.size*20));
 return {score,confidence,count:valid.length,classification:!valid.length?'NO_VERIFIED_SOCIAL':score>=70&&confidence>=60?'SOCIAL_WATCH':'LIMITED_SOCIAL',evidence:valid.slice(-8).map(e=>({source:e.source,url:e.url}))};
}
export function marketActivity(trades,now=Date.now()){
 const v=trades.filter(x=>now-x.at<15000),buys=v.filter(x=>x.side==='buy'),sells=v.filter(x=>x.side==='sell');
 const buyers=new Set(buys.map(x=>x.wallet).filter(Boolean)).size;
 return {buys:buys.length,sells:sells.length,buyers,momentum:v.length?clamp(50+buys.length*4+buyers*3-sells.length*9):null};
}
