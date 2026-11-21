import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
test('real server: sniper 4K signal, 11K next trade is CANCELLED, original 2.1 gets separate 6–10K baseline',
 {timeout:26000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-sniper-11k-'));
 const child=spawn(process.execPath,['--import',preload,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   FIRST_ALERT_SNIPER_ENABLED:'1',
   FIRST_ALERT_SNIPER_MIN_FDV_USD:'4000',
   FIRST_ALERT_SNIPER_MAX_FDV_USD:'6900',
   FIRST_ALERT_SNIPER_ENTRY_TIMEOUT_MS:'1800',
   FIRST_ALERT_SNIPER_PROFIT_TARGET_PCT:'0.08',
   FIRST_ALERT_SNIPER_MAX_HOLD_MS:'6000',
   TEST_MOCK_SNIPER_JUMP:'1',MAX_TRACKED_TOKENS:'8',
   JOURNAL_DIR:join(cwd,'.data/journal')},stdio:['ignore','pipe','pipe']});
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
  for(let i=0;i<120;i++){
   await new Promise(resolve=>setTimeout(resolve,115));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(x=>x.mint===MINT);
   if(token?.firstAlert?.status==='CANCELLED'&&token?.selectiveV21)break;
  }
  assert.ok(token?.firstAlert,
   'Independent sniper must have signaled before 11K trade '+JSON.stringify({
    token:token?.firstAlert,baseline:token?.firstSignal,stderr}));
  assert.equal(token.firstAlert.status,'CANCELLED');
  assert.equal(token.firstAlert.entryFdvUsd,null);
  assert.equal(token.firstAlert.alertFdvUsd>=4000&&token.firstAlert.alertFdvUsd<=6900,true);
  assert.equal(token.firstAlert.reason,'SNIPER_NEXT_TRADE_OUTSIDE_4000_6900');
  assert.equal(state.firstAlert.open,0);
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountFirstAlert.stakeUsd,50);
  assert.equal(state.paperAccountFirstAlert.availableCashUsd,1000);
  assert.equal(state.paperAccountFirstAlert.open,0);
  assert.equal(state.paperAccountFirstAlert.totalSpentOnEntriesUsd,0);
  assert.equal(state.focus.firstAlert.strategyMode,'SNIPER_FIFO');
  assert.deepEqual(state.focus.firstAlert.sniperEntryBandUsd,[4000,6900]);
  assert.equal(state.focus.entryMinUsd,6000);
  assert.equal(state.focus.entryMaxUsd,10000);
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.focus.selectiveV21.source,'FIRST_ALERT_ONLY');
  assert.ok(token.firstSignal,'2.1 baseline alert must exist independently of cancelled sniper');
  assert.ok(token.firstSignal.capUsd>=6000&&token.firstSignal.capUsd<=10000);
  assert.ok(token.selectiveV21,'Original 2.1 baseline must not be starved by sniper cancellation');
  assert.equal(token.selectiveV21.alertSource,'FIRST_ALERT');
  assert.ok(token.selectiveV21.alertFdvUsd>=6000&&token.selectiveV21.alertFdvUsd<=10000);
  assert.notEqual(token.selectiveV21.mode,'EARLY_FLOW_CONFIRMATION');
  assert.notEqual(token.selectiveV21.mode,'STRONG_CONTINUATION');
  const saved=JSON.parse(await readFile(join(cwd,'.data/first-alert-positions.json'),'utf8'));
  const sniper=saved.positions.find(x=>x.mint===MINT);
  assert.equal(sniper.status,'CANCELLED');
  assert.equal(sniper.fundingMode,'FIRST_ALERT_FUNDED_V1');
  assert.equal(sniper.sniperMode,'FIRST_ALERT_SNIPER_V1');
  assert.equal(sniper.entryFdvUsd,null);
  assert.equal(sniper.ruleSnapshot.sniperMaxFdvUsd,6900);
  const history=await(await fetch(url+'/api/trades?strategy=firstAlert')).json();
  assert.ok(history.rows.some(p=>p.mint===MINT&&p.status==='CANCELLED'));
  assert.equal(state.paperAccountV21.stakeUsd,50);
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
