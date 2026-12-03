import test from 'node:test';
import assert from 'node:assert/strict';
import {category5Completion,applyReplayedBasis} from '../mi/wallet-category5-completion.mjs';
function fixture(){
 const o={signature:'sale',slot:2,transactionIndex:0,account:'a',mint:'m',quantityRaw:'10',knownBasisQuantityRaw:'10',unknownBasisQuantityRaw:'0',knownConsumedCostLamports:'100',proceedsLamports:'120',conditionalPnlLamports:'20',classification:'FULL_KNOWN_ACCOUNT_FIFO',sourceLots:[{signature:'buy',quantityRaw:'10',costLamports:'100'}]};
 const inv={outcomes:[o]},base={slotWindow:{lower:1,upper:4},wallets:[{wallet:'w',providerTransactions:4,inventoryReplay:inv,externalPaymentSensitivity:{identicalSaleMembership:true,includingPayments:inv,excludingPayments:inv}}]};
 const c={wallet:'w',signature:'cycle',slot:3,canonical:[{eventKey:'e',program:'pumpswap',side:'buy'}]},full={...c,events:{records:[{user:'w',status:'EXACT_PARTICIPANT_LEG',canonicalEventKeys:['e'],program:'pumpswap',side:'buy',venueQuoteRaw:'5'}]},cycle:{status:'EXACT_OBSERVED_SOL_CYCLE',transactionNetLamports:'4',positive:true}},state={...c,events:[{...full.events.records[0],status:'EXACT_LIFECYCLE_EVENT_LEG'}],cycle:{status:'EXACT_STATE_SOL_CYCLE',transactionNetLamports:'4',positive:true}};
 const activity=new Map([['w',[{signature:'buy',slot:1,signed:true,payer:true,failed:false,fee:'1'},{signature:'sale',slot:2,signed:true,payer:true,failed:false,fee:'1'},{signature:'cycle',slot:3,signed:true,payer:true,failed:false,fee:'1'},{signature:'fail',slot:4,signed:true,payer:true,failed:true,fee:'3'}]]]);
 return {base,c,full,state,activity};
}
test('completion keeps inventory, cycles and payment sensitivity separate and charges failed fees once',()=>{
 const {base,c,full,state,activity}=fixture(),r=category5Completion(base,[c],[full],[state],activity);
 assert.equal(r.profitability.strict.conditionalPnlLamports,'20');assert.equal(r.profitability.strict.afterMatchedWalletFailedFeesLamports,'17');assert.equal(r.complex.exactCycleRecords,1);assert.equal(r.complex.cycleNetLamports,'4');assert.equal(r.complex.unionCanonicalEventLegs,1);assert.equal(r.profitability.inventoryAndCyclePnlCombined,false);assert.equal(r.category5Green,false);
});
test('conflicting overlapping evidence is excluded, not averaged or double counted',()=>{
 const {base,c,full,state,activity}=fixture();state.cycle.transactionNetLamports='5';state.events[0].venueQuoteRaw='6';
 const r=category5Completion(base,[c],[full],[state],activity);assert.equal(r.complex.exactCycleRecords,0);assert.equal(r.complex.unionCanonicalEventLegs,0);assert.equal(r.complex.unresolved.length,1);assert.equal(r.complex.eventConflicts.length,1);
});
test('invalid source lot or duplicate payer fails closed',()=>{
 const {base,c,full,state,activity}=fixture();base.wallets[0].inventoryReplay.outcomes[0].sourceLots[0].costLamports='99';assert.throws(()=>category5Completion(base,[c],[full],[state],activity));
});

test('replayed basis updates only original strict sale membership, not payment scenarios',()=>{
 const {base}=fixture(),known=base.wallets[0].inventoryReplay.outcomes[0],original={...known,classification:'UNKNOWN_BASIS',conditionalPnlLamports:null};
 base.wallets[0].inventoryReplay={outcomes:[original]};
 const basis={version:'CATEGORY5-V15-BASIS-INTEGRATION-1',recovered:1,matched:1,conditionalMatchedPnlLamports:'20',rows:[{wallet:'w',original,strict:known,source:'V15_WIDER_ACCOUNT_REPLAY'}]};
 const v=applyReplayedBasis(base,basis);assert.equal(v.wallets[0].inventoryReplay.outcomes[0].classification,'FULL_KNOWN_ACCOUNT_FIFO');assert.equal(base.wallets[0].inventoryReplay.outcomes[0].classification,'UNKNOWN_BASIS');assert.equal(v.wallets[0].externalPaymentSensitivity,base.wallets[0].externalPaymentSensitivity);
 assert.throws(()=>applyReplayedBasis(base,{...basis,rows:[{...basis.rows[0],strict:{...known,proceedsLamports:'121'}}]}));
});
