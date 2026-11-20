import test from 'node:test';
import assert from 'node:assert/strict';
import {WINDOWS,normalizeMarketCap,normalizeTrade,appendTrade,rollup,marketActivity} from '../market.mjs';
const SOL='So11111111111111111111111111111111111111112';
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

test('reports multi-resolution windows from one second to five minutes',()=>{
 assert.deepEqual(WINDOWS,[1000,3000,5000,15000,30000,60000,300000]);
});

test('marketCapSol is SOL fully diluted value not an amount in US dollars',()=>{
 assert.equal(normalizeMarketCap({marketCapSol:33.2,quoteMint:SOL}),33.2);
 assert.equal(normalizeMarketCap({marketCapQuote:38.6,marketCapSol:38.6,quoteMint:SOL}),38.6);
 assert.equal(normalizeMarketCap({marketCapSol:900,quoteMint:USDC,quoteContextResolved:false}),null);
 assert.equal(normalizeMarketCap({marketCapQuote:null,quoteMint:USDC}),null);
});

test('normalizes trade volumes only when the quote is SOL',()=>{
 const a=normalizeTrade({txType:'buy',quoteMint:SOL,quoteAmount:.42,marketCapSol:37,traderPublicKey:'Wallet1'},2000);
 assert.equal(a.sol,.42);assert.equal(a.capSol,37);assert.equal(a.wallet,'Wallet1');
 const b=normalizeTrade({txType:'sell',quoteMint:USDC,quoteAmount:20,marketCapQuote:null},2000);
 assert.equal(b.sol,null);assert.equal(b.capSol,null);
});

test('separate fast and slower trade windows and count distinct buyers',()=>{
 const now=400000;
 const trades=[
 {at:now-44000,side:'buy',sol:.2,wallet:'A',capSol:30},
 {at:now-4000,side:'buy',sol:.1,wallet:'A',capSol:32},
 {at:now-2500,side:'buy',sol:.25,wallet:'B',capSol:33},
 {at:now-600,side:'sell',sol:.05,wallet:'C',capSol:32.5}
 ];
 const one=rollup(trades,1000,now);assert.equal(one.buys,0);assert.equal(one.sells,1);
 const five=rollup(trades,5000,now);assert.equal(five.buys,2);assert.equal(five.sells,1);assert.equal(five.buyers,2);
 assert.ok(Math.abs(five.totalSol-.4)<1e-10);
 const minute=rollup(trades,60000,now);assert.equal(minute.buys,3);assert.equal(minute.sells,1);
 const activity=marketActivity(trades,now);
 assert.equal(activity.windows['3s'].buys,1);assert.equal(activity.windows['1m'].count,4);
 assert.equal(activity.chart.length,4);
});

test('trade events are bounded to five minutes',()=>{
 const trades=[];appendTrade(trades,{at:0,side:'buy'},400001);assert.equal(trades.length,0);
 appendTrade(trades,{at:400000,side:'buy',sol:.1},400001);assert.equal(trades.length,1);
});
