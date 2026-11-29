// The focused console must not silently re-enable legacy paper strategies.
// This test uses actual mock launch/trade events, NOT synthetic dashboard labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const mock=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('focused default: live pipeline advances while new legacy paper signals stay paused',
 {timeout:24000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-focused-legacy-off-'));
 // Deliberately remove the flag, even if user shell previously opted in.
 const env={...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
  SOL_USD_PRICE:'100',FOCUS_MODE:'1',
  FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
  MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')};
 delete env.LEGACY_NEW_ENTRIES_ENABLED;
 const child=spawn(process.execPath,
  ['--import',pathToFileURL(mock).href,server],
  {cwd,env,stdio:['ignore','pipe','pipe']});
 let stderr='',stdout='';
 child.stderr.on('data',b=>stderr+=String(b));
 try{
  const url=await new Promise((resolve,reject)=>{
   let finished=false;
   const timer=setTimeout(()=>finish(Error('startup timeout: '+stderr)),10000);
   function finish(err,value){
    if(finished)return;finished=true;clearTimeout(timer);
    err?reject(err):resolve(value);
   }
   child.stdout.on('data',buf=>{
    stdout+=String(buf);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.once('error',e=>finish(e));
   child.once('exit',code=>finish(Error('unexpected exit '+code+': '+stderr)));
  });
  let state,focus;
  for(let i=0;i<115;i++){
   await new Promise(resolve=>setTimeout(resolve,100));
   state=await(await fetch(url+'/api/state')).json();
   if(state.trades>=12)break;
  }
  assert.ok(state.trades>=8,'Provider fixture did not produce a live stream: '+
   JSON.stringify({trades:state.trades,stderr}).slice(0,300));
  const token=state.tokens.find(t=>t.mint===mint);
  assert.ok(token,'Live token was not observed');
  assert.equal(token.firstSignal,null,'Legacy strategy must not create a new watchlist entry');
  assert.equal(token.firstAlert,null);
  assert.equal(token.selectiveFirstAlert,null);
  assert.equal(token.selectiveV21,null);
  assert.equal(token.firstRunner,null);
  assert.equal(token.runnerHold,null);
  assert.equal(token.paper,null);
  focus=await(await fetch(url+'/api/focus')).json();
  assert.equal(focus.legacyNewEntriesEnabled,false);
  assert.equal(focus.realOrdersEnabled,false);
  assert.ok(focus.pipeline.totalLaunches>0);
  assert.ok(focus.pipeline.launches.some(t=>t.mint===mint));
  assert.ok(focus.pipeline.subscriptions.some(t=>t.mint===mint),
   'Subscribed live token must still appear despite archived strategies');
  assert.ok(Array.isArray(focus.pipeline.entries),
   'DIP research entries must remain available as their own pipeline lane');
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([
    new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2000))
   ]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
