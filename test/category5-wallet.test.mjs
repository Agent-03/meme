import test from 'node:test';
import assert from 'node:assert/strict';
import {rawFifo} from '../mi/category5-raw-fifo.mjs';
import {profile,forwardWindow,flows,validateTrade,profileFlowBuckets} from '../mi/category5-wallet.mjs';
const wallet='So11111111111111111111111111111111111111112',mint='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const make=(n,side,base,quote,extra={})=>({wallet,mint,pair:'p',eventKey:'e'+n,signature:'s'+n,slot:n,receiptId:n,chainAt:n*1000,receivedAt:n*1000,side,baseRaw:String(base),quoteRaw:String(quote),quoteSymbol:'SOL',quoteDecimals:9,baseDecimals:6,grossUsd:Number(quote)/100,program:'pumpfun',segment:'OBSERVED_CAPTURE_GAPS_UNVERIFIED',...extra});
test('exact raw allocation, two quote assets, integer overflow boundary',()=>{
 const rows=[make(1,'buy',3,10),make(2,'sell',1,8),make(3,'sell',2,12),make(4,'buy','9007199254740993','9007199254740993',{quoteSymbol:'USDC'}),make(5,'sell','9007199254740992','9007199254740992',{quoteSymbol:'USDC'})];
 const r=rawFifo(rows);
 assert.equal(r.byQuote.SOL.cost,'10');assert.equal(r.byQuote.SOL.matchedPnlRaw,'10');assert.equal(r.byQuote.USDC.matchedPnlRaw,'0');assert.equal(r.positions.find(p=>p.quote==='USDC').remainingRaw,'1');
 assert.deepEqual(r.outcomes.slice(0,2).map(x=>x.costRaw),['3','7']);
 assert.equal(r.netProfitVerified,false);
});
test('same slot and oversell fail closed, mark freshness and future refusal',()=>{
 const ambiguous=rawFifo([make(1,'buy',3,10),make(2,'sell',1,8,{slot:1})]);assert.equal(ambiguous.byQuote.SOL.ambiguousGroups,1);assert.equal(ambiguous.byQuote.SOL.matchedPnlRaw,null);
 const gap=rawFifo([make(1,'sell',4,10),make(2,'buy',3,10),make(3,'sell',4,8)]);assert.equal(gap.byQuote.SOL.unmatched,2);assert.equal(gap.positions[0].remainingRaw,'0');
 const k=JSON.stringify([mint,'SOL']),mark={eventKey:'m',baseRaw:'2',quoteRaw:'10',chainAt:2000,receivedAt:2000};
 assert.equal(rawFifo([make(1,'buy',3,10)],{[k]:mark},3000).positions[0].unrealizedRaw,'5');
 assert.equal(rawFifo([make(1,'buy',3,10)],{[k]:mark},1000).positions[0].unrealizedRaw,null);
 assert.equal(rawFifo([make(1,'buy',3,10)],{[k]:mark},200000).positions[0].unrealizedRaw,null);
});
test('integrated wallet profile exposes raw sizing, FIFO, fingerprints and descriptive gates',()=>{
 const rows=[make(1,'buy',3,10,{launchEvidence:{source:'NATIVE_CREATE_EVENT',chainAt:500,receivedAt:600,slot:0}}),make(2,'sell',3,15)];
 const p=profile(wallet,rows,{},3000);assert.equal(p.observations,2);assert.equal(p.rawLedger.byQuote.SOL.matchedPnlRaw,'5');assert.equal(p.behavior.entryTiming.samples,1);assert.equal(p.behavior.holding.samples,1);assert.equal(p.behavior.frequency.distinctTransactions,2);assert.equal(p.research.qualification.gates.sample,false);assert.equal(p.automationVerified,false);
 assert.equal(flows(rows).SOL.buyQuote,'10');
});
test('forward freeze rejects late arrivals, previously seen mints, future timestamps, and old receipts',()=>{
 const c={cursor:10,cutoffSlot:10,selectedAt:10000,deadlineAt:20000};
 const rows=[make(11,'buy',3,10,{mint:'old'}),make(12,'buy',3,10,{mint:'late',receiptId:9}),make(13,'buy',3,10,{mint:'late'}),make(14,'buy',3,10,{mint:'new'}),make(15,'sell',3,20,{mint:'new'}),make(16,'buy',3,10,{mint:'future',receivedAt:25000})];
 const f=forwardWindow(rows,c,['old'],18000);assert.equal(f.futureEvents,2);assert.equal(f.matchedNewMints,1);assert.equal(f.wins,1);assert.equal(f.statisticalEdgeVerified,false);
});
test('malformed projection row is refused',()=>assert.throws(()=>validateTrade({type:'trade'},10)));

test('canonical bridge accepts valid exact row and rejects altered event quantities',()=>{
 const r={...make(1,'buy',3,10),type:'trade',pair:wallet,eventKey:'a'.repeat(64),signature:'1'.repeat(64),ordinal:0,oraclePublished:900,payload:'ab'.repeat(8),eventUser:wallet,eventMint:mint,eventBase:'3',eventQuote:'10',name:'TradeEvent'};
 assert.equal(validateTrade(r,1).baseRaw,'3');assert.throws(()=>validateTrade({...r,eventQuote:'11'},1));assert.throws(()=>validateTrade({...r,baseRaw:'03'},1));assert.throws(()=>validateTrade(r,0));
});

test('emitted profile buckets conserve exact base and quote independently by side',()=>{
 const p=profile(wallet,[make(1,'buy','9007199254740993','9007199254740993'),make(2,'sell',2,3,{quoteSymbol:'USDC'})],{},3000);
 assert.deepEqual(profileFlowBuckets(p),{'SOL:buy':{events:1,base:9007199254740993n,quote:9007199254740993n},'USDC:sell':{events:1,base:2n,quote:3n}});
 assert.throws(()=>profileFlowBuckets({...p,observations:3}),/count mismatch/);
 const corrupt=structuredClone(p);corrupt.rawFlows.SOL.buyQuote='0';
 assert.throws(()=>profileFlowBuckets(corrupt),/inconsistent profile flow/);
 const bad=structuredClone(p);bad.rawFlows.USDC.sellBase='03';
 assert.throws(()=>profileFlowBuckets(bad),/invalid exact profile flow/);
});
test('full wallet profile handles the observed 263502-row population without argument spreading or chunking',()=>{
 const count=263502,rows=Array.from({length:count},(_,i)=>make(i+1,i%2?'sell':'buy',1,2,{quoteSymbol:i%4<2?'SOL':'USDC',grossUsd:null}));
 const p=profile(wallet,rows,{},(count+1)*1000);
 assert.equal(p.observations,count);assert.equal(p.research.lastSeen,count*1000);
 assert.equal(p.behavior.frequency.distinctTransactions,count);
 const b=profileFlowBuckets(p);
 assert.equal(Object.values(b).reduce((n,x)=>n+x.events,0),count);
 assert.equal(Object.values(b).reduce((n,x)=>n+x.base,0n),BigInt(count));
 assert.equal(Object.values(b).reduce((n,x)=>n+x.quote,0n),BigInt(count)*2n);
 assert.equal(p.rawLedger.byQuote.SOL.matched+p.rawLedger.byQuote.USDC.matched,count/2);
 assert.equal(p.netProfitVerified,false);
});
