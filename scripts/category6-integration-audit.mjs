// Serialized bounded smoke audit; no concurrent requests sharing the participant gate.
import {setTimeout as sleep} from 'node:timers/promises';
const [secondsArg='180',wallet,peer,mint]=process.argv.slice(2);
const seconds=Number(secondsArg);
if(!Number.isInteger(seconds)||seconds<30||seconds>900||![wallet,peer,mint].every(x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x))||wallet===peer)throw Error('usage: node scripts/category6-integration-audit.mjs SECONDS WALLET PEER MINT');
const base='http://127.0.0.1:8788/api/mi/';
async function get(path){try{const r=await fetch(base+path,{signal:AbortSignal.timeout(10000)});return {http:r.status,body:await r.json()};}catch(e){return {http:0,error:String(e)}}}
let samples=0,healthy=0,profiles=0,pairs=0,tokenViews=0,scenarios=0,scenarioNonempty=0,scenarioDiscounts=0,errors=0,first=null,last=null,firstNative=null,lastNative=null,peakLag=0,peakNativeLag=0;
const start=Date.now();
while(Date.now()-start<seconds*1000){
 const status=await get('participants/status');
 const profile=await get('participants/assessment?wallet='+wallet);
 const pair=await get('participants/assessment?wallet='+wallet+'&peer='+peer);
 const token=await get('participants/token?mint='+mint);
 const scenario=await get('participants/assessment?mint='+mint+'&quote=SOL');
 samples++;
 const s=status.body??{},h=s.workerHealth??{};
 if(status.http===200&&h.canonicalAlive&&h.nativeAlive&&!h.failed&&s.attributionRowid===s.rowid){healthy++;first??=s.rowid;last=s.rowid;firstNative??=s.nativeCursor;lastNative=s.nativeCursor;peakLag=Math.max(peakLag,s.rowidDistance);peakNativeLag=Math.max(peakNativeLag,s.nativeRowidDistance);}
 const p=profile.body?.behavior?.attribution;
 if(profile.http===200&&p&&p.walletFeePayer+p.walletOtherSigner+p.walletNotSigner===p.matchedSuccessfulNativeGroups&&p.matchedSuccessfulNativeGroups+p.conflicting+p.slotMismatch+p.nativeFailed+p.missingNative===p.canonicalGroups)profiles++;
 if(pair.http===200&&pair.body?.relationship?.ownershipVerified===false)pairs++;
 if(token.http===200&&token.body?.mint===mint)tokenViews++;
 if(scenario.http===200&&scenario.body?.available===true){
  const w=scenario.body.windows;
  if(!Array.isArray(w)||w.length!==6||w.some(x=>x.eligibleCandidateAddresses!==x.scenarioGroups.flat().length||x.hypotheticalRelationshipGroups!==x.scenarioGroups.length||x.scenarioDiscount!==x.eligibleCandidateAddresses-x.hypotheticalRelationshipGroups||x.independentEntityCount!==null))throw Error('scenario conservation failed');
  scenarios++;if(w.some(x=>x.eligibleCandidateAddresses>=2))scenarioNonempty++;if(w.some(x=>x.scenarioDiscount>0))scenarioDiscounts++;
 }
 if([status,profile,pair,token,scenario].some(x=>x.http!==200))errors++;
 console.log(JSON.stringify({sample:samples,statusHttp:status.http,profileHttp:profile.http,pairHttp:pair.http,tokenHttp:token.http,scenarioHttp:scenario.http,scenarioReason:scenario.body?.reason??scenario.body?.error,rowid:s.rowid,attributionRowid:s.attributionRowid,rowidDistance:s.rowidDistance,nativeCursor:s.nativeCursor,nativeRowidDistance:s.nativeRowidDistance,workerHealth:h,matchedNative:p?.matchedSuccessfulNativeGroups,scenarioWindows:scenario.body?.windows?.map(x=>({windowMs:x.windowMs,eligible:x.eligibleCandidateAddresses,hypotheticalGroups:x.hypotheticalRelationshipGroups,discount:x.scenarioDiscount}))}));
 await sleep(5000);
}
const checks={workerHealthObserved:healthy>0,canonicalAdvanced:last>first,nativeAdvanced:lastNative>firstNative,attributionConservationObserved:profiles>0,relationshipEndpointObserved:pairs>0,tokenEndpointObserved:tokenViews>0,scenarioEndpointObserved:scenarios>0};
const passed=Object.values(checks).every(Boolean);
console.log(JSON.stringify({scope:'CATEGORY6_BOUNDED_LIVE_SMOKE',samples,healthy,profiles,pairs,tokenViews,scenarios,scenarioNonempty,scenarioDiscounts,errors,first,last,firstNative,lastNative,peakLag,peakNativeLag,checks,passed,nonemptyScenarioVerified:scenarioNonempty>0,nonzeroDiscountObserved:scenarioDiscounts>0,ownershipVerified:false,coverageComplete:false,executionReady:false},null,2));
if(!passed)process.exitCode=1;
