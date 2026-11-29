import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const provider=fileURLToPath(new URL('./mock-early-cap-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('original 2.1 rollback refuses early $3K-$6K scouting despite stale env flags',
 {timeout:20000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-restored-v21-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(provider).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',PORT:'0',PUMPDEV_API_KEY:'test-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   SELECTIVE_V21_EARLY_ENABLED:'1',
   SELECTIVE_V21_CONTINUATION_ENABLED:'1',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')},
  stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 try{
  const url=await new Promise((resolve,reject)=>{
   let done=false;
   const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(value)};
   const timer=setTimeout(()=>finish(Error('No server '+stderr)),9000);
   child.stdout.on('data',buf=>{
    stdout+=String(buf);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',buf=>stderr+=String(buf));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  let data={},token;
  for(let i=0;i<90;i++){
   await new Promise(resolve=>setTimeout(resolve,100));
   data=await(await fetch(url+'/api/state')).json();
   token=data.tokens.find(t=>t.mint===MINT);
   if(data.trades>=11&&token?.selectiveV21)break;
  }
  assert.ok(data.trades>=9,'Mock token trades not received '+JSON.stringify({
   trades:data.trades,feed:data.feed,stderr}));
  assert.equal(data.focus.entryMinUsd,6000);
  assert.equal(data.focus.entryMaxUsd,10000);
  assert.equal(data.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(data.focus.selectiveV21.source,'FIRST_ALERT_ONLY');
  assert.equal(data.focus.selectiveV21.early.enabled,false,
   'Old SELECTIVE_V21_EARLY_ENABLED=1 must not enable scout');
  assert.equal(data.focus.selectiveV21.continuation.enabled,false,
   'Old SELECTIVE_V21_CONTINUATION_ENABLED=1 must not enable late chasing');
  assert.equal(data.paperAccountV21.startingBalanceUsd,1000);
  assert.equal(data.paperAccountV21.stakeUsd,50);
  assert.equal(data.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(data.paperAccountFirstAlert.stakeUsd,50);
  // The same original $6K-$10K focus signal now drives First Alert and 2.1.
  assert.ok(token?.firstAlert,'Original focused First Alert was not observed');
  assert.ok(token.firstAlert.alertFdvUsd>=6000&&token.firstAlert.alertFdvUsd<=10000);
  assert.equal(token.firstAlert.sniperMode,null);
  assert.equal(data.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(data.focus.firstAlert.sniperEnabled,false);
  assert.equal(token.firstAlert.alertFdvUsd,token.firstSignal?.capUsd);
  assert.ok(token.firstSignal,'Original focus baseline must still exist for restored 2.1');
  assert.ok(token.firstSignal.capUsd>=6000&&token.firstSignal.capUsd<=10000,
   'Selective 2.1 must retain $6K-$10K baseline');
  assert.ok(token.selectiveV21,'Original 2.1 must start from the shared original baseline');
  assert.equal(token.selectiveV21.alertSource,'FIRST_ALERT');
  assert.ok(token.selectiveV21.alertFdvUsd>=6000);
  assert.notEqual(token.selectiveV21.mode,'EARLY_FLOW_CONFIRMATION');
  assert.notEqual(token.selectiveV21.mode,'STRONG_CONTINUATION');
  const rows=(await(await fetch(url+'/api/trades?strategy=selectiveV21')).json()).rows;
  const row=rows.find(r=>r.mint===MINT);
  assert.ok(row);
  assert.equal(row.alertSource,'FIRST_ALERT');
  assert.ok(['DIRECT_CONFIRMATION','PULLBACK_RECLAIM',null]
   .includes(row.entryMode??null));
  assert.equal(row.entryEarlyEvidence,null);
  const saved=JSON.parse(await readFile(join(cwd,'.data/selective-v21-positions.json'),'utf8'));
  const position=saved.positions.find(p=>p.mint===MINT);
  assert.ok(position);
  assert.equal(position.ruleSnapshot.earlyEnabled,false);
  assert.equal(position.ruleSnapshot.continuationEnabled,false);
  assert.equal(position.rulesetVersion,'2.1-original-restored-v1');
  assert.equal((await fetch(url+'/api/trades?strategy=selectiveV21&format=csv')).status,200);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,1500))]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{force:true,recursive:true});
 }
});
