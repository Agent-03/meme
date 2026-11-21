import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {replayMint} from '../replay.mjs';

test('demo recording writes launches/trades to disk and serves actual observed replay',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-recorder-integration-'));
 const cwd=fileURLToPath(new URL('../',import.meta.url));
 const child=spawn(process.execPath,['server.mjs','--demo'],{
  cwd,
  env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'',
   JOURNAL_RECORD_DEMO:'1',JOURNAL_DIR:dir},
  stdio:['ignore','pipe','pipe']
 });
 try{
  const port=await new Promise((resolve,reject)=>{
   let output='',stderr='',complete=false;
   const done=(error,port)=>{
    if(complete)return;complete=true;clearTimeout(timer);
    error?reject(error):resolve(port);
   };
   const timer=setTimeout(()=>done(new Error('Server not started: '+stderr)),12000);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/MEME Radar research engine http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)done(null,Number(match[1]));
   });
   child.stderr.on('data',b=>{stderr+=String(b)});
   child.on('error',done);
   child.on('exit',(code)=>done(new Error('Server exited early '+code+': '+stderr)));
  });
  const base='http://127.0.0.1:'+port;
  const starting=await (await fetch(base+'/api/state')).json();
  assert.equal(starting.journal.enabled,true);
  const mint=starting.tokens[0].mint;
  assert.match(mint,/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  await new Promise(r=>setTimeout(r,1600));
  const online=await (await fetch(base+'/api/state')).json();
  assert.ok(online.journal.written>0,'Disk journal must contain confirmed flushed writes');
  const response=await fetch(base+'/api/replay?mint='+mint);
  assert.equal(response.status,200);
  const replay=await response.json();
  assert.equal(replay.launch.mint,undefined);
  assert.equal(replay.mint,mint);
  assert.ok(replay.observations.trades>=1);
  assert.ok(replay.candles.rows.length>=1);
  assert.ok(replay.signalHistory.events.length>=1,'Observed demo signal changes must be recorded for replay');
  assert.ok(replay.signalHistory.events.every(e=>typeof e.to==='string'));
  assert.ok(replay.coverage.slotMissingOnTrades>0,'Demo does not pretend on-chain slots exist');
  const submitted=await fetch(base+'/api/evidence',{
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({mint,event:{id:'claimed-1',source:'x',
    url:'https://x.com/example/status/1234567',
    observedAt:new Date().toISOString(),verified:true,independent:true,engagement:10000}})
  });
  assert.equal(submitted.status,202);
  assert.equal((await submitted.json()).verification,'USER_SUBMITTED_UNVERIFIED');
  const afterEvidence=await(await fetch(base+'/api/state')).json();
  assert.equal(afterEvidence.tokens.find(t=>t.mint===mint).social.count,0,
   'Caller-submitted claims must not count as independently verified social proof');
  const health=await (await fetch(base+'/api/health')).json();
  assert.equal(health.journal.enabled,true);
  assert.equal(health.journal.dropped,0);
  // The offline reader sees the same persisted events as the HTTP replay endpoint.
  const offline=await replayMint(mint,{directory:dir});
  assert.ok(offline.observations.events>=replay.observations.events);
 }finally{
  child.kill('SIGTERM');
  await new Promise(r=>child.once('exit',r));
  await rm(dir,{recursive:true,force:true});
 }
});
