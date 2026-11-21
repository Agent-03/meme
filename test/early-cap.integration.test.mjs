import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const provider=fileURLToPath(new URL('./mock-early-cap-provider.mjs',import.meta.url));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('Early Cap observes 3.5K buy flow, enters on later trade and exits only after 8K trigger',
 {timeout:22000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-early-cap-integrated-'));
 const child=spawn(process.execPath,['--import',provider,server],{
  cwd,env:{...process.env,FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   JOURNAL_DIR:join(cwd,'.data/journal'),SOL_USD_PRICE:'100',
   MAX_TRACKED_TOKENS:'8',EARLY_CAP_ENABLED:'1'},
  stdio:['ignore','pipe','pipe']
 });
 let error='';
 try{
  const base=await new Promise((resolve,reject)=>{
   let text='',done=false;
   const timer=setTimeout(()=>finish(Error('timeout '+error)),9000);
   function finish(err,value){if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(value)}
   child.stdout.on('data',b=>{
    text+=String(b);const m=text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m)finish(null,'http://127.0.0.1:'+m[1]);
   });
   child.stderr.on('data',b=>error+=String(b));
   child.on('exit',c=>finish(Error('server exited '+c+' '+error)));
  });
  let state,token;
  for(let i=0;i<75;i++){
   state=await(await fetch(base+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
   if(token?.earlyCap?.status==='CLOSED')break;
   await delay(100);
  }
  assert.equal(token?.earlyCap?.status,'CLOSED',JSON.stringify({
   earlyCap:token?.earlyCap,feed:state?.feed,error:error.slice(0,1000)
  }));
  assert.equal(token.earlyCap.strategy,'EARLY_CAP_SNIPER');
  assert.ok(token.earlyCap.signalFdvUsd>=3000&&token.earlyCap.signalFdvUsd<=4000);
  assert.ok(token.earlyCap.entryFdvUsd>=3000&&token.earlyCap.entryFdvUsd<=4000);
  assert.equal(token.earlyCap.exits.length,1);
  assert.equal(token.earlyCap.exits[0].reason,'TARGET_8000');
  assert.ok(token.earlyCap.exits[0].observedSequence>
   token.earlyCap.exits[0].triggerSequence);
  assert.equal(token.earlyCap.exits[0].execution.status,'MODEL_ONLY');
  assert.equal(state.strategyLab.rows.length,6);
  assert.equal(state.earlyCap.closed,1);
  assert.ok(state.strategyLab.rows.find(r=>r.key==='earlyCap').closed===1);
  await delay(350);
  const saved=JSON.parse(await readFile(join(cwd,'.data/early-cap-positions.json'),'utf8'));
  const p=saved.positions[0];
  assert.equal(p.status,'CLOSED');
  assert.equal(p.entrySequence,token.earlyCap.entrySequence);
  assert.equal(p.exits[0].triggerSequence< p.exits[0].observedSequence,true);
  const response=await fetch(base+'/api/replay?mint='+MINT);
  assert.equal(response.status,200);
  const replay=await response.json();
  assert.equal(replay.earlyCapSimulation.available,true);
  assert.equal(replay.earlyCapSimulation.status,'CLOSED');
  assert.equal(replay.earlyCapSimulation.entryObservedFdvUsd,p.entryFdvUsd);
  assert.equal(replay.strategyValidation.strategies.earlyCap.violations,0);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(r=>child.once('exit',r)),delay(1500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
