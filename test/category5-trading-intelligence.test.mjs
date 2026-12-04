import test from 'node:test';
import assert from 'node:assert/strict';
import {walletQuality,observeWindow,MAYHEM,assertRefreshProgress,participantContext} from '../mi/wallet-trading-intelligence.mjs';
function profile(wallet,options={}){
 const outcomes=Array.from({length:40},(_,i)=>({quote:'SOL',mint:'m'+(i%20),slot:i+1,eventKey:'e'+i,costRaw:'100',proceedsRaw:'120',pnlRaw:'20'}));
 return {wallet,observations:100,rawFlows:{SOL:{buyCount:50,sellCount:options.sales??50,buyQuote:'5000',sellQuote:'6000'}},rawLedger:{byQuote:{SOL:{matched:40,cost:'4000',proceeds:'4800'}}},outcomes};
}
test('quality uses full sale denominator and independent mint concentration, not wallet wealth',()=>{
 const p=walletQuality(profile('a'));assert.equal(p.quotes.SOL.tier,'OBSERVED_POSITIVE_CANDIDATE');assert.equal(p.quotes.SOL.matchedFraction,.8);assert.equal(p.quotes.SOL.conditionalGrossReturn,.2);assert.equal(p.capitalBalanceVerified,false);
 assert.equal(walletQuality(profile('a',{sales:60})).quotes.SOL.tier,'OBSERVED_NOT_QUALIFIED');
 assert.equal(walletQuality(profile(MAYHEM)).quotes.SOL.tier,'EXCLUDED_ROLE');
 assert.equal(walletQuality(profile('a'),{labels:['OBSERVED_INTERMEDIARY_ACTIVITY']}).quotes.SOL.tier,'EXCLUDED_ROLE');
});
test('reject inconsistent outcome totals and duplicate sale keys',()=>{const p=profile('a');p.outcomes[1].eventKey=p.outcomes[0].eventKey;assert.throws(()=>walletQuality(p));});
const trade=(wallet,eventKey,signature,side='buy',quoteSymbol='SOL',quoteRaw='200',baseRaw='20')=>({wallet,mint:'token',eventKey,signature,side,quoteSymbol,quoteRaw,baseRaw,slot:100});
test('convergence separates quote currencies, net positions, and shared transactions',()=>{
 const profiles=new Map(['a','b','c'].map(w=>[w,walletQuality(profile(w))]));
 const a=observeWindow([trade('a','1','s1'),trade('b','2','s2'),trade('c','3','s3','sell'),trade('b','4','s4','buy','USDC'),trade('unknown','5','s5')],profiles,{lower:90,upper:110});
 const sol=a.tokens.find(t=>t.quote==='SOL');assert.equal(sol.candidateAccumulatingAddresses,2);assert.equal(sol.candidateDistributingAddresses,1);assert.equal(sol.convergenceCandidate,true);assert.equal(sol.candidateBuyShare,.666666);assert.equal(sol.members.find(m=>m.wallet==='a').maxBuyVsPriorMean,2);assert.equal(sol.independentOwnershipVerified,false);assert.equal(a.tokens.find(t=>t.quote==='USDC').candidateAccumulatingAddresses,0);
 const b=observeWindow([trade('a','1','s'),trade('b','2','s')],profiles,{lower:90,upper:110});assert.equal(b.tokens[0].convergenceCandidate,false);assert.equal(b.tokens[0].sharedTransactionCandidateAddresses,2);
});
test('quote net alone is not accumulation; duplicate or out-of-window evidence rejected',()=>{
 const p=new Map([['a',walletQuality(profile('a'))]]);
 const a=observeWindow([trade('a','1','s1'),trade('a','2','s2','sell','SOL','100','30')],p,{lower:90,upper:110});assert.equal(a.tokens[0].candidateAccumulatingAddresses,0);
 assert.throws(()=>observeWindow([trade('a','1','s1'),trade('a','1','s2')],p,{lower:90,upper:110}));assert.throws(()=>observeWindow([trade('a','1','s1')],p,{lower:101,upper:110}));
});

test('participant evidence distinguishes observed repeated signing from unverified automation',()=>{const p=profile('a');p.research={systematic:true};const x=participantContext(p,{labels:['REPEATED_SIGNED_PAYER_ACTIVITY'],activity:{transactions:10,signed:9,feePayer:8}});assert.equal(x.role,'REPEATED_SIGNED_PAYER_ACTIVITY');assert.equal(x.nativeSignedFraction,.9);assert.equal(x.automationVerified,false);assert.equal(participantContext(p).role,'UNRESOLVED_PARTICIPANT_ROLE');assert.equal(participantContext(profile(MAYHEM)).role,'DOCUMENTED_MAYHEM_VAULT')});
test('quality refresh preserves prior wallet counts and quote flow without assuming stable PnL',()=>{const a=walletQuality(profile('a'));const b=structuredClone(a);b.observations++;b.quotes.SOL.buyEvents++;b.quotes.SOL.buyTurnoverRaw='5100';b.quotes.SOL.conditionalGrossPnlRaw='-20';assert.doesNotThrow(()=>assertRefreshProgress(a,b));b.quotes.SOL.buyTurnoverRaw='4999';assert.throws(()=>assertRefreshProgress(a,b));assert.throws(()=>assertRefreshProgress(a,{...a,wallet:'b'}))});
