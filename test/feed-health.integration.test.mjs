import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('stalled launch-only provider warns and pauses discovery, then resumes on an actual trade',
 {timeout:22000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-feed-health-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'test-key',
   SOL_USD_PRICE:'100',MAX_TRACKED_TOKENS:'8',DISCOVERY_SLOT_RESERVE:'3',
   JOURNAL_DIR:join(cwd,'.data/journal'),TRADE_FEED_STALE_MS:'1000',
   TRADE_FEED_MIN_LAUNCHES:'3',ENFORCE_LOCAL_QUOTA:'0',
   TEST_MOCK_FEED_STALL:'1',TEST_MOCK_FEED_RECOVER:'1'},
  stdio:['ignore','pipe','pipe']
 });
 let output='',errors='';
 try{
  const base=await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error('Server did not start: '+errors)),10000);
   child.stdout.on('data',part=>{
    output+=String(part);
    const m=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m){clearTimeout(timeout);resolve('http://127.0.0.1:'+m[1])}
   });
   child.stderr.on('data',part=>errors+=String(part));
   child.once('exit',code=>{clearTimeout(timeout);reject(Error('Server exit '+code+': '+errors))});
  });
  let stalled=null;
  const untilStale=Date.now()+10000;
  while(Date.now()<untilStale){
   const s=await(await fetch(base+'/api/state')).json();
   if(s.feed?.status==='STALE'){stalled=s;break}
   await wait(150);
  }
  assert.ok(stalled,'Expected stale feed after new launches without trade observations: '+errors);
  assert.equal(stalled.connected,true);
  assert.equal(stalled.authed,true);
  assert.ok(stalled.subscriptions>0);
  assert.equal(stalled.feed.providerQuotaConfirmed,false);
  assert.equal(stalled.feed.newEntriesPaused,true);
  assert.equal(stalled.feed.source,'observed_launches_without_trades');
  assert.ok(stalled.feed.launchesSinceTrade>=3);
  assert.equal(stalled.capacity.discoveryPaused,true);
  const lastBeforeRecovery=stalled.feed.lastTradeAt;
  let recovered=null;
  const untilHealthy=Date.now()+6000;
  while(Date.now()<untilHealthy){
   const s=await(await fetch(base+'/api/state')).json();
   if(s.feed?.status==='HEALTHY'&&s.feed.lastTradeAt>lastBeforeRecovery){
    recovered=s;break;
   }
   await wait(150);
  }
  assert.ok(recovered,'Expected fresh trade to restore HEALTHY feed without restart: '+errors);
  assert.equal(recovered.feed.newEntriesPaused,false);
  assert.equal(recovered.capacity.discoveryPaused,false);
  assert.equal(recovered.feed.launchesSinceTrade,0);
  const health=await(await fetch(base+'/api/health')).json();
  assert.equal(health.feed.status,'HEALTHY');
  assert.equal(health.feed.source,'received_trades');
 }finally{
  // On Windows SIGTERM can terminate a child before its journal close handler
  // flushes buffered observations. Verify durability while it is still alive.
  const directory=join(cwd,'.data/journal');
  for(let attempt=0;attempt<30;attempt++){
   const names=await readdir(directory).catch(()=>[]);
   const lines=(await Promise.all(names.filter(n=>n.endsWith('.ndjson'))
    .map(n=>readFile(join(directory,n),'utf8').catch(()=>'')))).join('');
   if(lines.includes('"type":"feed_health_transition"')&&
      lines.includes('"to":"STALE"')&&lines.includes('"to":"HEALTHY"'))break;
   await wait(100);
  }
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),wait(2500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  const names=await readdir(directory).catch(()=>[]);
  const textData=(await Promise.all(names.filter(n=>n.endsWith('.ndjson'))
   .map(n=>readFile(join(directory,n),'utf8')))).join('');
  const events=textData.split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const transitions=events.filter(e=>e.type==='feed_health_transition').map(e=>e.to);
  assert.ok(transitions.includes('STALE'),
   'Stale feed must be journaled for later audit: '+transitions.join(','));
  assert.ok(transitions.includes('HEALTHY'),
   'Feed recovery must be journaled for later audit');
  await rm(cwd,{recursive:true,force:true});
 }
});
