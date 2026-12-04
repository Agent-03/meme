import test from 'node:test';
import assert from 'node:assert/strict';
import {rawFifo} from '../mi/category5-raw-fifo.mjs';
import {walletQuality} from '../mi/wallet-trading-intelligence.mjs';
import {seedWallet,qualityFromState,buildGroupPatch,applyPatches,activationAllowed,validateJournalRecord,SERVICE_VERSION} from '../mi/wallet-incremental.mjs';
const row=(rowid,slot,side,quoteRaw='100',wallet='a',mint='m',quoteSymbol='SOL')=>({rowid,slot,side,quoteRaw,wallet,mint,quoteSymbol,baseRaw:'10',chainAt:slot*1000,receiptId:rowid,eventKey:'e'+rowid});
function profile(rows,wallet='a'){
 const rawFlows={};for(const r of rows){const f=rawFlows[r.quoteSymbol]??={buyCount:0,sellCount:0,buyBase:'0',sellBase:'0',buyQuote:'0',sellQuote:'0'};f[r.side+'Count']++;for(const [k,v] of [['Base',r.baseRaw],['Quote',r.quoteRaw]])f[r.side+k]=(BigInt(f[r.side+k])+BigInt(v)).toString()}
 const l=rawFifo(rows);return {wallet,observations:rows.length,rawFlows,rawLedger:l,outcomes:l.outcomes};
}
test('incremental groups preserve full replay profitability, flow and new wallets',()=>{
 const old=[row(1,1,'buy'),row(2,2,'sell','120'),row(3,3,'buy','200','a','other')],p=profile(old),q=walletQuality(p),states=new Map([['a',seedWallet(p,q,3)]]);
 const all=[...old,row(4,4,'buy'),row(5,5,'sell','140'),row(6,6,'sell','220','a','other'),row(7,7,'buy','50','b')];
 const patches=[buildGroupPatch(all.filter(x=>x.wallet==='a'&&x.mint==='m'),3,7,states.get('a')),buildGroupPatch(all.filter(x=>x.mint==='other'),3,7,states.get('a')),buildGroupPatch([all[6]],3,7,null)];
 const changed=applyPatches(states,patches,4);assert.equal(changed.size,2);assert.deepEqual(qualityFromState(states.get('a')).quotes,walletQuality(profile(all.filter(x=>x.wallet==='a'))).quotes);assert.deepEqual(qualityFromState(states.get('b')).quotes,walletQuality(profile([all[6]],'b')).quotes);
});
test('late and same-slot events replay the affected group rather than append invalid FIFO',()=>{
 const old=[row(1,1,'buy'),row(2,3,'sell','120')],p=profile(old),states=new Map([['a',seedWallet(p,walletQuality(p),2)]]);
 const all=[...old,row(3,3,'buy')],patch=buildGroupPatch(all,2,3,states.get('a'));assert.equal(patch.lateOrSameSlotRows,1);applyPatches(states,[patch],1);assert.equal(qualityFromState(states.get('a')).quotes.SOL.matchedSales,0);
});
test('changed historical outcome and duplicate delta membership fail closed',()=>{
 const old=[row(1,1,'buy'),row(2,2,'sell','120')],p=profile(old),s=seedWallet(p,walletQuality(p),2),states=new Map([['a',s]]);
 assert.throws(()=>buildGroupPatch([row(1,1,'buy','90'),old[1],row(3,3,'buy')],2,3,s));
 const patch=buildGroupPatch([...old,row(3,3,'buy')],2,3,s);assert.throws(()=>applyPatches(states,[patch,patch],2));assert.equal(states.get('a').observations,2);
});
test('refresh activation is prospective and journal records are ordered',()=>{
 const pending={anchor:{latestSlot:100,checkpoint:{cursor:20},observedAtMs:1000}};
 assert.equal(activationAllowed(pending,{lower:100,checkpoint:{cursor:21},observedAtMs:1001}),false);
 assert.equal(activationAllowed(pending,{lower:101,checkpoint:{cursor:21},observedAtMs:1001}),true);
 assert.throws(()=>validateJournalRecord({version:SERVICE_VERSION,kind:'WINDOW',sequence:2,previousArtifactSha256:'bad'},2,'good'));
 assert.doesNotThrow(()=>validateJournalRecord({version:SERVICE_VERSION,kind:'WINDOW',sequence:2,previousArtifactSha256:'good'},2,'good'));
});
