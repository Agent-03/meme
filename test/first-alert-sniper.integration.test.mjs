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

test('real server: original First Alert restored; stale Sniper env ignored; Selective 2.1 preserved',
 {timeout:26000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-first-alert-restored-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   // Deliberately stale local config MUST NOT reactivate Sniper.
   FIRST_ALERT_SNIPER_ENABLED:'1',
   FIRST_ALERT_SNIPER_MIN_FDV_USD:'4000',
   FIRST_ALERT_SNIPER_MAX_FDV_USD:'6900',
   FIRST_ALERT_SNIPER_ENTRY_TIMEOUT_MS:'1800',
   FIRST_ALERT_SNIPER_PROFIT_TARGET_PCT:'0.08',
   FIRST_ALERT_SNIPER_MAX_HOLD_MS:'6000',
   FIRST_ALERT_ENTRY_TIMEOUT_MS:'10000',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']});
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let done=false,output='';
   const timer=setTimeout(()=>finish(Error('Startup timeout '+stderr)),10000);
   function finish(err,val){
    if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(val);
   }
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('Exited '+code+': '+stderr)));
  });
  let state,token;
  for(let i=0;i<140;i++){
   await new Promise(resolve=>setTimeout(resolve,100));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(x=>x.mint===MINT);
   if(token?.firstAlert?.alertAt&&token.firstSignal&&state.trades>=8)break;
  }
  assert.ok(token?.firstAlert,
   'The original focused alert should start First Alert: '+JSON.stringify({token,stderr}).slice(0,3000));
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.firstAlert.sniperEnabled,false);
  assert.equal(state.focus.firstAlert.source,'BASELINE_FOCUS_SIGNAL');
  assert.equal(state.focus.firstAlert.entryTimeoutMs,10000);
  assert.equal(state.focus.entryMinUsd,6000);
  assert.equal(state.focus.entryMaxUsd,10000);
  assert.ok(token.firstSignal);
  assert.ok(token.firstSignal.capUsd>=6000&&token.firstSignal.capUsd<=10000);
  assert.equal(token.firstAlert.alertFdvUsd,token.firstSignal.capUsd,
   'First Alert and Selective 2.1 must use the same focus watchlist event');
  assert.ok(['PENDING_ENTRY','OPEN','CLOSED','UNRESOLVED'].includes(token.firstAlert.status));
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountFirstAlert.stakeUsd,50);
  assert.equal(state.paperAccountV21.stakeUsd,50);
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.focus.selectiveV21.source,'FIRST_ALERT_ONLY');
  assert.equal(state.focus.selectiveV21.early.enabled,false);
  assert.equal(state.focus.selectiveV21.continuation.enabled,false);
  const saved=JSON.parse(await readFile(join(cwd,'.data/first-alert-positions.json'),'utf8'));
  const position=saved.positions.find(x=>x.mint===MINT);
  assert.ok(position);
  assert.equal(position.sniperMode,null);
  assert.equal(position.ruleSnapshot.sniperEnabled,false);
  assert.equal(position.ruleSnapshot.maxEntryWaitMs,10000);
  assert.equal(position.fundingMode,'FIRST_ALERT_FUNDED_V1');
  const history=await(await fetch(url+'/api/trades?strategy=firstAlert')).json();
  assert.ok(history.rows.some(x=>x.mint===MINT&&x.sniperMode===null));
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
