import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
const provider=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const mint='11111111111111111111111111111111';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('saved 2.1 $50 OPEN exposure survives restart; .env focus wins over shell', {timeout:17000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-v21-account-'));
 await mkdir(join(cwd,'.data'),{recursive:true});
 await writeFile(join(cwd,'.env'),
  'FOCUS_MODE=1\nFOCUS_ENTRY_MIN_USD=3000\nFOCUS_ENTRY_MAX_USD=4000\n'+
  'PAPER_ACCOUNT_STARTING_USD=1000\nPAPER_ACCOUNT_ENTRY_USD=50\nSELECTIVE_V21_ENABLED=1\n');
 const pos={mint,strategy:'SELECTIVE_FIRST_ALERT_V21',status:'OPEN',
  alertAt:Date.now()-10000,alertSequence:1,alertFdvUsd:3500,
  openedAt:Date.now()-9000,entrySequence:2,entryFdvUsd:3600,
  stakeUsd:50,units:50/(3600*1.013),remainingFraction:1,
  lastObservedFdvUsd:3600,peakObservedFdvUsd:3600,
  realizedProxyPnlUsd:0,exits:[],pendingExit:null,
  ruleSnapshot:{entrySlippageBps:100,exitSlippageBps:100,feeBpsPerSide:30}};
 await writeFile(join(cwd,'.data','selective-v21-positions.json'),
  JSON.stringify({version:1,positions:[pos]}));
 const child=spawn(process.execPath,['--import',pathToFileURL(provider).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   FOCUS_MODE:'0',SOL_USD_PRICE:'100',MAX_TRACKED_TOKENS:'8',
   JOURNAL_DIR:join(cwd,'.data','journal')},stdio:['ignore','pipe','pipe']
 });
 let stderr='',base='';
 try{
  base=await new Promise((resolve,reject)=>{
   let done=false,output='';
   const timer=setTimeout(()=>finish(Error('Server timed out '+stderr)),8000);
   function finish(error,url){if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(url)}
   child.stdout.on('data',b=>{
    output+=String(b);const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  await delay(250);
  const r=await fetch(base+'/api/state');assert.equal(r.status,200);
  const state=await r.json();
  assert.equal(state.focus.enabled,true);
  assert.ok(state.config.overriddenShellSettings.includes('FOCUS_MODE'));
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.stakeUsd,50);
  assert.equal(state.paperAccountV21.cashUsd,950);
  assert.equal(state.paperAccountV21.openCostBasisUsd,50);
  assert.equal(state.paperAccountV21.open,1);
  assert.equal(state.paperAccountV21.slotsAffordable,19);
  assert.ok(state.focus.activeStrategies.includes('selectiveV21'));
  const history=await(await fetch(base+'/api/trades?strategy=selectiveV21')).json();
  assert.ok(history.rows.some(p=>p.mint===mint&&p.status==='OPEN'));
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(1500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
