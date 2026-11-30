import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const server=fileURLToPath(new URL('../mi/server.mjs',import.meta.url));
test('MI1 default local server exposes only read-only market intelligence, no strategy routes',
 {timeout:12000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-mi1-api-'));
 const child=spawn(process.execPath,[server],{
  env:{...process.env,PORT:'0',MI_OFFLINE:'1',
   MI_JOURNAL_DIR:dir,
   MI_TOKEN_STATE:join(dir,'tokens.json'),
   MI_USAGE_LEDGER:join(dir,'usage.json')},stdio:['ignore','pipe','pipe']
 });
 let stderr='';
 child.stderr.on('data',x=>stderr+=x.toString());
 try{
  const base=await new Promise((resolve,reject)=>{
   let stdout='',settled=false;
   const timer=setTimeout(()=>finish(Error('Startup timeout '+stderr)),7000);
   function finish(err,value){
    if(settled)return;settled=true;clearTimeout(timer);
    err?reject(err):resolve(value);
   }
   child.stdout.on('data',buffer=>{
    stdout+=buffer.toString();
    const found=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(found)finish(null,'http://127.0.0.1:'+found[1]);
   });
   child.once('error',error=>finish(error));
   child.once('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  const status=await(await fetch(base+'/api/mi/status')).json();
  assert.equal(status.configured,false);
  assert.equal(status.connectionState,'MISSING_HELIUS_API_KEY');
  assert.equal(status.noTrading,true);
  assert.equal(status.transactionsDecoded,false);
  assert.equal(status.native.connected,false);
  assert.equal(status.walletIntelligence.connected,false);
  assert.equal(status.walletIntelligence.receipts,0);
  assert.equal(status.walletIntelligence.netProfitVerified,false);
  assert.equal(status.subscriptions.length,0);
  assert.equal(status.quota.actualCreditsRemaining,null);
  const page=await(await fetch(base+'/')).text();
  assert.match(page,/TOKEN INTELLIGENCE/);
  assert.match(page,/OBSERVATION ONLY/);
  assert.match(page,/Live <span>tokens/);
  assert.doesNotMatch(page,/BUY NOW|PAPER P\/L|FIRST ALERT/i);
  const walletPage=await(await fetch(base+'/wallets')).text();
  assert.match(walletPage,/WALLET INTELLIGENCE/);
  assert.match(walletPage,/No verified wallet profitability/);
  const wallets=await(await fetch(base+'/api/mi/wallets')).json();
  assert.deepEqual(wallets.wallets,[]);assert.equal(wallets.coverageComplete,false);
  assert.equal((await fetch(base+'/api/mi/wallet?address=invalid')).status,400);
  assert.equal((await fetch(base+'/api/mi/wallet?address='+'5'.repeat(44))).status,404);
  assert.equal((await fetch(base+'/api/mi/wallet-participants?mint=invalid')).status,400);
  assert.equal((await fetch(base+'/api/mi/wallet-similar?address=invalid')).status,400);
  assert.equal((await fetch(base+'/api/mi/wallet-similar?address='+'5'.repeat(44))).status,404);
  assert.deepEqual((await(await fetch(base+'/api/mi/wallet-participants?mint='+'5'.repeat(44))).json()).participants,[]);
  assert.equal((await fetch(base+'/api/mi/wallets',{method:'POST'})).status,405);
  const research=await(await fetch(base+'/api/mi/wallet-research')).json();
  assert.equal(research.history.scope,'FINALIZED_WALLET_ADDRESS_ONLY');
  assert.equal(research.history.netProfitVerified,false);
  assert.equal((await fetch(base+'/api/mi/wallet-history?address='+'5'.repeat(44))).status,404);
  const historyTrack=await fetch(base+'/api/mi/wallet-history-track',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wallet:'5'.repeat(44),enabled:true})});
  assert.equal(historyTrack.status,200);
  assert.equal((await(await fetch(base+'/api/mi/wallet-history?address='+'5'.repeat(44))).json()).coverageComplete,false);
  assert.equal(research.version,'MI4C-DISC-3');assert.deepEqual(research.whales,[]);assert.deepEqual(research.leaderboard,[]);
  const watchAddress='5'.repeat(44);
  const watch=await fetch(base+'/api/mi/wallet-watch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wallet:watchAddress,watching:true})});
  assert.equal(watch.status,200);
  assert.equal((await(await fetch(base+'/api/mi/wallet-research')).json()).watch[0].wallet,watchAddress);
  assert.equal((await fetch(base+'/api/mi/wallet-watch',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://example.com'},body:JSON.stringify({wallet:watchAddress,watching:false})})).status,403);
  assert.deepEqual((await(await fetch(base+'/api/mi/wallet-reconciliation?address='+watchAddress)).json()).records,[]);
  assert.equal((await fetch(base+'/api/mi/wallet-reconcile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wallet:watchAddress,signature:'3'.repeat(88)})})).status,400);
  const tokens=await(await fetch(base+'/api/mi/tokens')).json();
  assert.equal(tokens.total,0);
  assert.deepEqual(tokens.tokens,[]);
  assert.equal(tokens.readOnly,true);
  assert.equal(tokens.source,'NATIVE_CONFIRMED_PROGRAM_EVENTS');
  assert.equal(tokens.coverage.complete,false);
  assert.equal(status.liveDelivery.intervalMs,100);
  // Verify the local stream returns a genuine initial snapshot without waiting
  // for external providers. Cancel the persistent response before shutdown.
  const abort=new AbortController();
  try{
   const live=await fetch(base+'/api/mi/live',{signal:abort.signal});
   assert.equal(live.status,200);
   assert.match(live.headers.get('content-type'),/text\/event-stream/);
   const reader=live.body.getReader();const decoder=new TextDecoder();
   let wire='';
   while(!wire.includes('data: ')||!wire.slice(wire.indexOf('data: ')).includes('\n\n')){
    const result=await reader.read();assert.equal(result.done,false);
    wire+=decoder.decode(result.value,{stream:true});
   }
   const frame=JSON.parse(wire.split('\n').find(line=>line.startsWith('data: ')).slice(6));
   assert.equal(frame.tokens.activeOnly,true);
   assert.deepEqual(frame.tokens.tokens,[]);
   assert.equal(frame.status.connectionState,'MISSING_HELIUS_API_KEY');
   await reader.cancel();
  }finally{abort.abort()}

  assert.equal((await fetch(base+'/api/mi/watch',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({mint:'5'.repeat(44),watching:true})
  })).status,404,'Watch is only allowed for a known token');
  assert.equal((await fetch(base+'/api/dip-paper')).status,404);
  assert.equal((await fetch(base+'/api/mi/export?day=..%2F.env')).status,400);
  const archives=await(await fetch(base+'/api/mi/archives')).json();
  assert.ok(Array.isArray(archives.days));
  const health=await(await fetch(base+'/api/mi/health')).json();
  assert.equal(health.tradingEnabled,false);
  assert.equal((await fetch(base+'/api/mi/status',{method:'POST'})).status,405);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(r=>child.once('exit',r)),
    new Promise(r=>setTimeout(r,2000))]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(dir,{recursive:true,force:true});
 }
});
