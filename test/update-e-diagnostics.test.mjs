import test from 'node:test';
import assert from 'node:assert/strict';
import {coalescePaperDiagnostic} from '../diagnostic-policy.mjs';
test('unchanged paper checks do not emit duplicate journal diagnostics even hours later',()=>{
 const t={paperDiagnosticLogKey:null,paperDiagnosticLoggedAt:0};
 let emitted=0;
 for(let i=0;i<7200;i++){
  if(coalescePaperDiagnostic(t,'ELIGIBLE|FAST|none',1000+i*1000))emitted++;
 }
 assert.equal(emitted,1);
 assert.equal(t.paperDiagnosticLoggedAt,1000);
});
test('important eligibility or failure transitions remain journal-visible',()=>{
 const t={paperDiagnosticLogKey:null,paperDiagnosticLoggedAt:0};
 const signatures=[
  'NO_QUALIFYING|STANDARD|TOO_FEW_BUYS',
  'NO_QUALIFYING|STANDARD|TOO_FEW_BUYS',
  'ELIGIBLE|FAST|',
  'PAPER_CAPACITY_FULL|FAST|',
  'PAPER_CAPACITY_FULL|FAST|',
  'ELIGIBLE|FAST|'
 ];
 const changed=signatures.map((s,i)=>coalescePaperDiagnostic(t,s,1000+i*1000));
 assert.deepEqual(changed,[true,false,true,true,false,true]);
 assert.equal(t.paperDiagnosticLoggedAt,6000);
});
test('diagnostics reject incomplete timestamps or signatures',()=>{
 assert.throws(()=>coalescePaperDiagnostic({},null,1000),/required/);
 assert.throws(()=>coalescePaperDiagnostic({},'a',NaN),/required/);
});
