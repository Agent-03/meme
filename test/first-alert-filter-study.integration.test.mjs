import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('live server: First Alert study is read-only, three ledgers are saved, baseline unchanged and CSV exports all decisions',
 {timeout:26000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-name-bias-study-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   FIRST_ALERT_STUDY_ENABLED:'1',
   FIRST_ALERT_STUDY_MAX_CHASE_PCT:'0.05',
   FIRST_ALERT_STUDY_CREATOR_LOSS_VETO_MIN:'2',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')},
  stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let finished=false,stdout='';
   const finish=(err,value)=>{
    if(finished)return;finished=true;clearTimeout(timer);
    err?reject(err):resolve(value);
   };
   const timer=setTimeout(()=>finish(Error('Server startup timeout '+stderr)),10000);
   child.stdout.on('data',buf=>{
    stdout+=String(buf);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',buf=>stderr+=String(buf));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  let state,study,token;
  for(let i=0;i<135;i++){
   await new Promise(resolve=>setTimeout(resolve,110));
   state=await(await fetch(url+'/api/state')).json();
   study=state.firstAlertStudy;
   token=state.tokens.find(x=>x.mint===MINT);
   if(study?.baseline?.signals>0&&
    study?.variants?.CHASE_ONLY?.signals>0&&token?.firstAlert)break;
  }
  assert.ok(study?.baseline?.signals>0,
   'Original First Alert signal did not reach experiment: '+JSON.stringify({
    trades:state?.trades,focus:state?.focus,stderr}).slice(0,2000));
  assert.equal(study.mode,'FORWARD_ONLY_PAPER_RESEARCH');
  assert.equal(study.enabled,true);
  assert.equal(study.variants.NAME_HISTORY.filtered,1);
  assert.equal(study.variants.COMBINED.filtered,1);
  assert.equal(study.variants.CHASE_ONLY.signals,1);
  assert.ok(study.variants.CHASE_ONLY.pending+study.variants.CHASE_ONLY.open+
   study.variants.CHASE_ONLY.closed+study.variants.CHASE_ONLY.cancelled>=1);
  assert.equal(study.variants.NAME_HISTORY.closed,0);
  assert.equal(study.variants.NAME_HISTORY.account.startingCashUsd,1000);
  assert.equal(study.variants.CHASE_ONLY.account.stakeUsd,50);
  assert.equal(study.variants.COMBINED.account.startingCashUsd,1000);
  assert.ok(token.firstAlert,'Original First Alert must remain enabled');
  assert.equal(token.firstAlert.sniperMode,null);
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  assert.equal(study.observedOriginalClosed,0,
   'No predeployment trade winners should be backfilled as a future signal');

  const api=await(await fetch(url+'/api/first-alert-study')).json();
  assert.equal(api.baseline.signals,study.baseline.signals);
  assert.equal(api.recent[0].evidence.priorNameWins,0);
  assert.equal(api.recent[0].evidence.knownAtSignal,true);
  assert.ok(api.recent[0].mint===MINT);

  const csvRes=await fetch(url+'/api/first-alert-study?format=csv');
  assert.equal(csvRes.status,200);
  assert.ok(csvRes.headers.get('content-type').includes('text/csv'));
  const csv=await csvRes.text();
  assert.ok(csv.includes('priorNameClosed,priorNameWins'));
  assert.ok(csv.includes('CHASE_ONLY'));
  assert.ok(csv.includes('NAME_HISTORY'));
  assert.ok(csv.includes('COMBINED'));
  assert.ok(csv.includes('NO_EARLIER_SAME_NAME_WIN'));

  let persisted;
  for(let i=0;i<25;i++){
   try{
    persisted=JSON.parse(await readFile(join(cwd,'.data/first-alert-filter-study.json'),'utf8'));
    if(persisted?.variants?.COMBINED?.length)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(persisted.version,1);
  assert.equal(persisted.variants.COMBINED.length,1);
  assert.equal(persisted.variants.NAME_HISTORY.length,1);
  assert.equal(persisted.variants.CHASE_ONLY.length,1);
  assert.equal(persisted.variants.COMBINED[0].evidenceAtSignal.priorNameWins,0);
  assert.ok(Array.isArray(persisted.originalClosed));
  // The real baseline ledger and other strategy files still exist separately.
  const original=JSON.parse(await readFile(join(cwd,'.data/first-alert-positions.json'),'utf8'));
  assert.ok(original.positions.some(x=>x.mint===MINT));
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2000))]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
