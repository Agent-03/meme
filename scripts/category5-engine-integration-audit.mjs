#!/usr/bin/env node
// Bounded live local API sampling; no remote requests or execution.
import {setTimeout as sleep} from 'node:timers/promises';
const [secondsArg='360',mint='2qfq44XEx7gL81cFjoicWR35jVL8tFMr2wvvtFXWpump',wallet='Eb1SBvVCMPKNTCP12NHR4r5qeLsqxYrRgHa6MLWJ7ozK',portArg='8788']=process.argv.slice(2);
const seconds=Number(secondsArg),port=Number(portArg);
if(!Number.isSafeInteger(seconds)||seconds<30||seconds>3600||!Number.isSafeInteger(port)||port<1025||port>65535||!/^\w{32,44}$/.test(mint)||!/^\w{32,44}$/.test(wallet))throw Error('invalid bounded sample options');
const base='http://127.0.0.1:'+port;
async function get(path){try{const r=await fetch(base+path,{signal:AbortSignal.timeout(5000)});return {code:r.status,body:await r.json()}}catch(e){return {code:0,error:e.name}}}
let start=Date.now(),samples=0,healthy=0,caught=0,combined=0,profiles=0,first=null,last=null,peak=0,window5m=false,errors=0;
while(Date.now()-start<seconds*1000){
 const [a,b,c,d]=await Promise.all([get('/api/mi/wallet-intelligence'),get('/api/mi/market-intelligence?mint='+mint+'&quote=SOL'),get('/api/mi/wallets?wallet='+wallet),get('/api/mi/ingestion')]);
 samples++;const v=a.body??{};
 if(a.code===200&&v.integrated&&v.current&&v.observerAlive&&v.maintenanceAlive){
  healthy++;caught+=Number(v.caughtUp===true);first??=v;last=v;peak=Math.max(peak,v.rowidDistance??0);window5m||=(v.rolling?.windows??[]).some(x=>x.windowMs===300000&&x.events>0);
  if(b.code===200&&b.body?.executionReady===false&&b.body?.atomicCrossComponentSnapshot===false)combined++;
  if(c.code===200&&c.body?.wallet===wallet&&c.body?.executionReady===false)profiles++;
 }else errors++;
 console.log(JSON.stringify({sample:samples,walletHttp:a.code,combinedHttp:b.code,profileHttp:c.code,ingestionHttp:d.code,collectionReady:d.body?.collectionReady,rowid:v.rowid,rowidDistance:v.rowidDistance,notifications:v.projectionNotifications,wakeups:v.notificationWakeups,maintenanceAlive:v.maintenanceAlive,rolling:v.rolling?.windows}));
 await sleep(5000);
}
const checks={integratedWorkersObserved:healthy>0,canonicalCursorAdvanced:!!first&&!!last&&last.rowid>first.rowid,commitNotificationsObserved:!!last&&last.projectionNotifications>0,notificationWakeupsObserved:!!last&&last.notificationWakeups>0,caughtUpObserved:caught>0,combinedViewObserved:combined>0,profileObserved:profiles>0,fiveMinuteWindowNonempty:window5m};
const result={scope:'BOUNDED_LIVE_ENGINE_API_SMOKE',samples,healthy,caught,combined,profiles,errors,peakRowidDistance:peak,firstRowid:first?.rowid,lastRowid:last?.rowid,notifications:last?.projectionNotifications,wakeups:last?.notificationWakeups,checks,passed:Object.values(checks).every(Boolean),coverageComplete:false,executionReady:false};
console.log(JSON.stringify(result,null,2));if(!result.passed)process.exitCode=2;
