import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const provider=fileURLToPath(new URL('./mock-early-cap-provider.mjs',import.meta.url));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('Early Cap remains retired even when stale .env enables it',
 {timeout:20000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-retired-early-cap-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(provider).href,server],{
  cwd,env:{...process.env,FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   JOURNAL_DIR:join(cwd,'.data/journal'),SOL_USD_PRICE:'100',
   MAX_TRACKED_TOKENS:'8',EARLY_CAP_ENABLED:'1'},
  stdio:['ignore','pipe','pipe']
 });
 let error='';
 try{
  const base=await new Promise((resolve,reject)=>{
   let output='',done=false;
   const timer=setTimeout(()=>finish(Error('timeout '+error)),9000);
   function finish(err,value){if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(value)}
   child.stdout.on('data',b=>{
    output+=String(b);const m=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m)finish(null,'http://127.0.0.1:'+m[1]);
   });
   child.stderr.on('data',b=>error+=String(b));
   child.on('exit',c=>finish(Error('server exited '+c+' '+error)));
  });
  await delay(1500);
  const state=await(await fetch(base+'/api/state')).json();
  assert.equal(state.earlyCap.enabled,false);
  assert.equal(state.focus.earlyCap.enabled,false);
  assert.ok(!state.focus.activeStrategies.includes('earlyCap'));
  assert.ok(state.focus.inactiveStrategies.includes('earlyCap'));
  const history=await(await fetch(base+'/api/trades?strategy=earlyCap')).json();
  assert.equal(history.total,0);
  assert.ok(state.strategyLab.rows.some(r=>r.key==='selectiveFirstAlert'));
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(r=>child.once('exit',r)),delay(1500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
