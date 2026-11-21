import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger,recordLedger,publicLedger,saveLedger} from '../ledger.mjs';
import {marketActivity} from '../market.mjs';

test('lifetime buy/sell counters do not reset when rolling windows expire',()=>{
 const start=500000;
 const ledger=createLedger();
 const trades=[
  {at:start,side:'buy',wallet:'W1',sol:0.5,capSol:30},
  {at:start+100,side:'sell',wallet:'W2',sol:0.1,capSol:31},
  {at:start+200,side:'buy',wallet:'W1',sol:0.2,capSol:31},
  {at:start+300,side:'buy',wallet:'W3',sol:0.4,capSol:32}
 ];
 for(const t of trades)recordLedger(ledger,t);
 assert.deepEqual([ledger.buys,ledger.sells,ledger.buyers.size],[3,1,2]);
 const afterWindow=marketActivity(trades,start+6000);
 assert.equal(afterWindow.windows['5s'].buys,0);
 assert.equal(afterWindow.windows['5s'].sells,0);
 const totals=publicLedger(ledger);
 assert.equal(totals.buys,3);
 assert.equal(totals.sells,1);
 assert.equal(totals.buyers,2);
 assert.ok(Math.abs(totals.totalSol-1.2)<1e-12);
 assert.equal(totals.scope.includes('before subscription'),true);
});
test('serialized lifetime totals restore correctly after a process restart',()=>{
 const original=createLedger();
 recordLedger(original,{at:1000,side:'buy',wallet:'WALLET_A',sol:.3});
 recordLedger(original,{at:1500,side:'sell',wallet:'WALLET_B',sol:.15});
 const restored=createLedger(JSON.parse(JSON.stringify(saveLedger(original))));
 recordLedger(restored,{at:400000,side:'buy',wallet:'WALLET_A',sol:.7});
 recordLedger(restored,{at:401000,side:'buy',wallet:'WALLET_C',sol:null});
 assert.equal(restored.buys,3);
 assert.equal(restored.sells,1);
 assert.equal(restored.buyers.size,2);
 assert.equal(restored.missingVolumeEvents,1);
 assert.equal(restored.firstObservedAt,1000);
 assert.equal(restored.lastObservedAt,401000);
 assert.ok(Math.abs(restored.buySol-1.0)<1e-12);
});
test('does not count bogus trades or invalid SOL amounts',()=>{
 const l=createLedger();
 recordLedger(l,{side:'create',at:1,sol:8});
 recordLedger(l,{side:'buy',at:2,wallet:'A',sol:-4});
 assert.equal(l.buys,1);
 assert.equal(l.missingVolumeEvents,1);
 assert.equal(publicLedger(l).totalSol,null);
});
