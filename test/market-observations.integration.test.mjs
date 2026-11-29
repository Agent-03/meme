import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {MarketObservationLedger} from '../market-observations.mjs';
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const M='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpump';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('Phase A server recovers journaled trades after atomic checkpoint and marks restart gap',
 {timeout:22000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-phase-a-'));
 const dir=join(cwd,'.data'),journal=join(dir,'journal');
 await mkdir(journal,{recursive:true});
 const start=Date.now()-20000;
 const ledger=new MarketObservationLedger();
 ledger.launch({mint:M,at:start});
 ledger.coverage({mint:M,at:start+50,kind:'CONFIRMED'});
 ledger.feed({at:start+60,status:'HEALTHY'});
 const checkpoint=ledger.serialize({savedAt:start+70,
  journalCursor:{runId:'previous-meme-run',seq:3}});
 await writeFile(join(dir,'market-observations.json'),JSON.stringify(checkpoint));
 const day=new Date(start).toISOString().slice(0,10);
 const journalTail=[
  {schema:1,runId:'previous-meme-run',seq:1,type:'launch',at:start,mint:M},
  {schema:1,runId:'previous-meme-run',seq:2,type:'subscription_confirmed',at:start+50,mint:M},
  {schema:1,runId:'previous-meme-run',seq:3,type:'feed_health_transition',
   at:start+60,to:'HEALTHY'},
  {schema:1,runId:'previous-meme-run',seq:4,type:'trade',at:start+100,mint:M,
   side:'buy',sol:1.25,capSol:90,solUsd:100,solUsdAt:start+99,
   wallet:'TestBuyerOne'},
  {schema:1,runId:'previous-meme-run',seq:5,type:'trade',at:start+200,mint:M,
   side:'buy',sol:1,capSol:110,solUsd:100,solUsdAt:start+199,
   wallet:'TestBuyerTwo'},
  {schema:1,runId:'previous-meme-run',seq:6,type:'coverage_gap',at:start+300,
   mint:M,reason:'collector_disconnected'}
 ];
 await writeFile(join(journal,day+'.ndjson'),
  journalTail.map(e=>JSON.stringify(e)).join('\n')+'\n');
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:journal},stdio:['ignore','pipe','pipe']});
 let stderr='',url='',closed=false;
 try{
  url=await new Promise((resolve,reject)=>{
   let done=false,text='';
   const timeout=setTimeout(()=>finish(Error('Startup timed out: '+stderr)),9000);
   function finish(error,result){
    if(done)return;done=true;clearTimeout(timeout);
    if(error)reject(error);else resolve(result);
   }
   child.stdout.on('data',b=>{
    text+=String(b);
    const match=text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('Exit '+code+' '+stderr)));
  });
  const result=await(await fetch(url+'/api/market-observations?limit=100')).json();
  const token=result.recentLaunches.find(t=>t.mint===M);
  assert.ok(token,'Tail-replayed token must remain in durable observation checkpoint');
  assert.equal(token.observedTrades,2);
  assert.equal(token.firstObservedFdvUsd,9000);
  assert.equal(token.observedTenKCrossedAt,start+200);
  assert.equal(token.coverageGaps,1);
  assert.equal(token.coverageStatus,'RESTART_UNCONFIRMED');
  assert.equal(result.journalRecovery.tailEvents,3);
  assert.equal(result.journalRecovery.tailIncomplete,false);
  assert.equal(result.entryGate,false);
  assert.equal(result.windows[300000].tenKCrossings,1);
  assert.equal((await(await fetch(url+'/api/state')).json()).paperAccountFirstAlert.stakeUsd,50);
  child.kill('SIGTERM');
  await new Promise(resolve=>child.once('exit',resolve));closed=true;
  const persisted=JSON.parse(await readFile(join(dir,'market-observations.json'),'utf8'));
  const saved=MarketObservationLedger.restore(persisted);
  assert.ok(saved.recentTokens({limit:100}).some(t=>t.mint===M&&t.observedTrades===2));
  assert.equal(saved.summary(Date.now()).entryGate,false);
 }finally{
  if(!closed&&child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(1500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
