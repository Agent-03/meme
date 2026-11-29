import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('DR.1 end-to-end: high-cap real-received mock crossings, independent slot, durable receipts and baseline untouched',
 {timeout:26000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-dr1-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   TEST_MOCK_DIP_RESEARCH:'1',DIP_DISCOVERY_ENABLED:'1',
   DIP_DISCOVERY_SLOTS:'1',MAX_TRACKED_TOKENS:'8',
   JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let resolved=false,output='';
   const complete=(error,value)=>{
    if(resolved)return;resolved=true;clearTimeout(timer);
    error?reject(error):resolve(value);
   };
   const timer=setTimeout(()=>complete(Error('startup timeout '+stderr)),9000);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)complete(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>complete(Error('exited '+code+' '+stderr)));
  });
  let state,high;
  for(let i=0;i<125;i++){
   await new Promise(resolve=>setTimeout(resolve,120));
   state=await(await fetch(url+'/api/state')).json();
   high=state.dipDiscovery;
   if(high?.counts?.crossings?.['100000']>=1)break;
  }
  assert.ok(high,'Missing DR1 research state '+stderr);
  assert.equal(high.phase,'DR1_HIGH_CAP_DISCOVERY');
  assert.equal(high.researchOnly,true);
  assert.equal(high.controlsTrading,false);
  assert.equal(high.rugRiskVerified,false);
  assert.equal(high.paperOrders,false);
  assert.equal(high.counts.observedHighCap,1);
  for(const level of ['15000','30000','60000','100000']){
   assert.equal(high.counts.crossings[level],1,
    level+' missing: '+JSON.stringify(high).slice(0,3400));
  }
  const token=high.tokens.find(t=>t.mint===MINT);
  assert.ok(token);
  assert.ok(token.firstAbove15kAt>0);
  assert.equal(token.initialAboveIsCrossing,true);
  assert.ok(token.acceptedTrades>=10);
  assert.equal(token.coverageGaps,0);
  assert.equal(high.subscription.enabled,true);
  assert.equal(high.subscription.slots,1);
  // selected counts only the optional research lane at this instant.
  // A token already protected by a normal/pinned lane is not double-counted.
  // Historical covered milestone receipts above prove it was monitored.
  assert.ok(high.subscription.selected>=0&&
   high.subscription.selected<=high.subscription.slots,
   'Research-only slots may never exceed their configured budget');
  assert.equal(token.coverageStatus,'CONFIRMED');
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);

  const detail=await(await fetch(url+'/api/dip-discovery')).json();
  assert.ok(detail.tokens.some(t=>t.mint===MINT));
  assert.ok(detail.tokens[0].crossings['100000']?.at);
  const csvRes=await fetch(url+'/api/dip-discovery?format=csv');
  assert.equal(csvRes.status,200);
  assert.ok(csvRes.headers.get('content-type').includes('text/csv'));
  const csv=await csvRes.text();
  assert.ok(csv.includes('100k_crossed_at'));
  assert.ok(csv.includes(MINT));
  assert.equal((await fetch(url+'/api/dip-discovery?format=xml')).status,400);

  let saved;
  for(let i=0;i<25;i++){
   try{
    saved=JSON.parse(await readFile(join(cwd,'.data/dip-discovery.json'),'utf8'));
    if(saved.totalCrossings?.['100000']===1)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(saved.version,1);
  assert.equal(saved.totalCrossings['100000'],1);
  assert.equal(saved.records.find(t=>t.mint===MINT).crossings['100000'].segment,1);
  assert.ok(saved.journalCursor?.runId);
  assert.ok(Number.isSafeInteger(saved.journalCursor?.seq));

  let found=false;
  for(let i=0;i<20;i++){
   try{
    const text=await readFile(join(cwd,'.data/journal',
     new Date(token.firstAbove15kAt).toISOString().slice(0,10)+'.ndjson'),'utf8');
    found=text.includes('"type":"dip_milestone_crossed"')&&
     text.includes('"thresholdUsd":100000');
    if(found)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,120));
  }
  assert.equal(found,true,'DR1 milestone must be in append-only journal');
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
