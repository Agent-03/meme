import test from 'node:test';
import assert from 'node:assert/strict';
import {advancePaperLedger,DEFAULT_PAPER_RULES} from '../paper.mjs';
import {readFileSync} from 'node:fs';

const now=200000, mint='AuditPaperToken';
const rules={...DEFAULT_PAPER_RULES,fastVolumeEnabled:false,
 minSignalConfirmMs:0,minQualifiedSamples:1,minSampleSpacingMs:0,
 minPreviousBuySol3s:0,exitRequiresNextTrade:false};
const metrics={coverageConfirmed:true,volumeComplete3s:true,volumeComplete5s:true,
 buySol3s:1.6,buySol5s:2.5,netSol3s:1.1,uniqueBuyers3s:5,
 buyWalletConcentration5s:0.25,buySolPrevious3s:0.6,
 sellSol5s:0.3,sells5s:1};
function tick(seq,fdvUsd,at=now+seq*500,over={}){
 return {mint,seq,now:at,isNewTrade:true,tradeSide:'buy',fdvUsd,
  quoteAt:at-300,lastTradeAt:at,launchAt:now-1000,
  tracking:true,stage:'SAMPLING',entryDismissed:false,
  intelligence:{state:'POTENTIAL_RUNNER',metrics},...over};
}
test('in-memory ledger retains favorable move even when no EXIT or other event occurs',()=>{
 const ledger=new Map();
 const a=advancePaperLedger(ledger,tick(1,6500),rules);
 assert.equal(a.position.status,'PENDING_ENTRY');
 const b=advancePaperLedger(ledger,tick(2,6600),rules);
 assert.equal(b.position.status,'OPEN');
 const c=advancePaperLedger(ledger,tick(3,7200),rules);
 assert.deepEqual(c.events,[]);
 assert.equal(c.changed,true);
 assert.equal(ledger.get(mint).bestObservedFdvUsd,7200);
 assert.equal(ledger.get(mint).advanced,true);
 const closed=advancePaperLedger(ledger,tick(4,6600),rules);
 assert.equal(closed.position.status,'CLOSED');
 assert.equal(closed.events[0].exit.reason,'RETURNED_TO_ENTRY');
});
test('ledger persists qualified confirmation samples through ticks with no paper event',()=>{
 const ledger=new Map(),long={...rules,minSignalConfirmMs:3000,minQualifiedSamples:2,
 minSampleSpacingMs:650,minPreviousBuySol3s:0.1};
 const begin=advancePaperLedger(ledger,tick(1,6500,now+100),long);
 assert.equal(begin.position.status,'PENDING_ENTRY');
 const sample=advancePaperLedger(ledger,tick(2,6600,now+1100),long);
 assert.deepEqual(sample.events,[]);
 assert.equal(sample.position.qualifiedSamples,2);
 assert.equal(ledger.get(mint).qualifiedSamples,2);
 const json=JSON.stringify([...ledger.values()]);
 const restored=new Map(JSON.parse(json).map(p=>[p.mint,p]));
 const opened=advancePaperLedger(restored,tick(3,6700,now+3300),long);
 assert.equal(opened.position.status,'OPEN');
 assert.equal(opened.events[0].action,'OPEN');
});
test('stale valuation cannot be used for new paper entry, stop, or take-profit',()=>{
 const ledger=new Map();
 advancePaperLedger(ledger,tick(1,6500),rules);
 const missing=advancePaperLedger(ledger,tick(2,null),rules);
 assert.equal(missing.position.status,'PENDING_ENTRY');
 assert.ok(missing.position.pendingFailures.includes('NO_VALID_FDV'));
 // A new valid tick is required after the missing quote.
 const recovered=advancePaperLedger(ledger,tick(3,6600),rules);
 assert.equal(recovered.position.status,'OPEN');
 const ignored=advancePaperLedger(ledger,tick(4,null),rules);
 assert.equal(ignored.position.status,'OPEN');
 assert.deepEqual(ignored.events,[]);
});
test('source integration preserves paper state between silent events and passes trade-specific cap',()=>{
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/advancePaperLedger\(paperPositions,current,/);
 assert.match(server,/if\(changed\)\{\s*t\.paperStatus=position\.status;/);
 assert.match(server,/if\(!events\.length\)queuePaperSave\(\)/);
 assert.match(server,/const candidateCap=isNewTrade\?tradeCapSol:t\.capSol/);
 assert.match(server,/assess\(t,now,true,trade\.side,trade\.capSol,executionEvidence,trade\.sol\)/);
 assert.match(server,/captureExecutionEvidence\(e,trade,solUsd,now\)/);
});
