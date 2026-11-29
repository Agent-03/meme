import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const preload=fileURLToPath(new URL('./mock-paused-provider.mjs',import.meta.url));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const position=(name,status='OPEN')=>({
 mint:MINT,status,stakeUsd:100,
 units:status==='PENDING_ENTRY'?0:.012,
 remainingFraction:status==='PENDING_ENTRY'?0:1,
 entryFdvUsd:status==='PENDING_ENTRY'?null:6500,
 openedAt:status==='PENDING_ENTRY'?null:100000,
 entrySequence:status==='PENDING_ENTRY'?null:8,alertAt:99000,
 alertSequence:7,signalAt:99000,signalSequence:7,
 pendingExit:status==='OPEN'?{
  reason:'FIRST_OBSERVED_SELL',triggerAt:101000,triggerSequence:15,
  triggerFdvUsd:7200}:null,
 lastObservedFdvUsd:7200,realizedProxyPnlUsd:0,exits:[],
 ruleSnapshot:{enabled:true,stakeUsd:100,feeBpsPerSide:30,
  quoteMaxAgeMs:90000,exitSlippageBps:100,entrySlippageBps:100},
 ...(name==='shadow'?{shadowRuleSnapshot:{enabled:true,
  quoteMaxAgeMs:90000,exitSlippageBps:100}}:{})
});
const snapshot=async(file)=>JSON.parse(await readFile(file,'utf8'));
async function start(cwd){
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',MAX_TRACKED_TOKENS:'8',
   JOURNAL_DIR:join(cwd,'.data/journal')},
  stdio:['ignore','pipe','pipe']
 });
 let stderr='';
 child.stderr.on('data',b=>stderr+=String(b));
 const url=await new Promise((resolve,reject)=>{
  let output='',finished=false;
  const timeout=setTimeout(()=>done(new Error('Startup timeout: '+stderr)),9000);
  function done(error,value){
   if(finished)return;finished=true;clearTimeout(timeout);
   error?reject(error):resolve(value);
  }
  child.stdout.on('data',b=>{
   output+=String(b);
   const m=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
   if(m)done(null,'http://127.0.0.1:'+m[1]);
  });
  child.once('error',e=>done(e));
  child.once('exit',code=>done(Error('Unexpected exit '+code+': '+stderr)));
 });
 return {child,url,stderr:()=>stderr};
}
async function stop(child){
 if(child.exitCode===null){
  const exited=new Promise(resolve=>child.once('exit',resolve));
  child.kill('SIGTERM');
  await Promise.race([exited,pause(2000)]);
  if(child.exitCode===null){child.kill('SIGKILL');await exited}
 }
}
async function fixture({paper='OPEN',shadow='OPEN',first='OPEN',hold=null,dismissed=false}={}){
 const cwd=await mkdtemp(join(tmpdir(),'meme-lifecycle-'));
 await mkdir(join(cwd,'.data'),{recursive:true});
 await writeFile(join(cwd,'.data/paper-positions.json'),JSON.stringify({
  version:1,positions:[position('paper',paper)]}));
 await writeFile(join(cwd,'.data/shadow-positions.json'),JSON.stringify({
  version:1,positions:[position('shadow',shadow)]}));
 await writeFile(join(cwd,'.data/first-alert-positions.json'),JSON.stringify({
  version:1,positions:[position('first',first)]}));
 if(hold)await writeFile(join(cwd,'.data/runner-hold-positions.json'),JSON.stringify({
  version:1,positions:[position('runner',hold)]}));
 await writeFile(join(cwd,'.data/entries.json'),JSON.stringify({
  version:1,pins:[{mint:MINT,pinnedAt:99000,name:'Test',
   symbol:'TEST',firstSignal:{at:99000,setupType:'EARLY_ACCUMULATION',capUsd:6500}}],
  dismissed:dismissed?[MINT]:[]}));
 return cwd;
}
const get=async(url)=>await(await fetch(url+'/api/state')).json();
test('restart preserves all 4 OPEN positions and exit intents, then dismissal resolves them once',
 {timeout:25000},async()=>{
 const cwd=await fixture({hold:'OPEN'});let process=null;
 try{
  process=await start(cwd);
  let result=null;
  for(let i=0;i<30;i++){
   const s=await get(process.url);
   const token=s.tokens.find(t=>t.mint===MINT);
   if(token?.tracking&&token.firstAlert&&token.paper&&token.shadow&&token.runnerHold){
    result={token,state:s};break
   }
   await pause(80);
  }
  assert.ok(result,'Expected restored OPEN token in API: '+process.stderr());
  let {token}=result;
  assert.equal(token.paper.status,'OPEN');
  assert.equal(token.shadow.status,'OPEN');
  assert.equal(token.firstAlert.status,'OPEN');
  assert.equal(token.runnerHold.status,'OPEN');
  assert.equal(token.runnerHold.pendingExit.triggerSequence,15);
  assert.equal(token.runnerHold.monitoring.status,'INTERRUPTED');
  assert.equal(token.firstAlert.pendingExit.triggerSequence,15);
  assert.equal(token.paper.pendingExit.triggerSequence,15);
  assert.equal(token.paper.monitoring.status,'INTERRUPTED',
   'No trades => no demonstrated health even with subscription ACK');
  assert.equal(token.firstAlert.monitoring.continuous,false);
  assert.equal(token.firstAlert.monitoring.pendingExitCoverageGap,true);
  const firstSaved=await snapshot(join(cwd,'.data/first-alert-positions.json'));
  assert.equal(firstSaved.positions[0].coverage.status,'OBSERVING');
  assert.equal(firstSaved.positions[0].pendingExit.coverageGapAfterTrigger,true);
  assert.equal(firstSaved.positions[0].exits.length,0);
  await stop(process.child);process=null;

  // A second process must not make a new paper purchase or reset pending exit.
  process=await start(cwd);
  let s=await get(process.url);
  token=s.tokens.find(t=>t.mint===MINT);
  assert.ok(token,'Open position must survive restart even without original observations');
  assert.equal(token.firstAlert.status,'OPEN');
  assert.equal(token.firstAlert.pendingExit.triggerSequence,15);
  assert.equal(token.runnerHold.pendingExit.triggerSequence,15);
  assert.equal(token.runnerHold.realizedProxyPnlUsd,0);
  assert.equal(token.firstAlert.realizedProxyPnlUsd,0);
  assert.equal(token.paper.entryFdvUsd,6500);
  const response=await fetch(process.url+'/api/entries/dismiss',{
   method:'POST',headers:{'content-type':'application/json',
    'x-meme-radar-action':'dismiss-entry'},
   body:JSON.stringify({mint:MINT})
  });
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.affectedStrategies.sort(),
   ['first_alert_trade','paper_trade','shadow_trade','runner_hold_trade'].sort());
  s=await get(process.url);
  token=s.tokens.find(t=>t.mint===MINT);
  assert.equal(token.paper.status,'UNRESOLVED');
  assert.equal(token.shadow.status,'UNRESOLVED');
  assert.equal(token.firstAlert.status,'UNRESOLVED');
  assert.equal(token.runnerHold.status,'UNRESOLVED');
  assert.equal(token.runnerHold.monitoring.status,'ENDED_UNRESOLVED');
  assert.equal(token.firstAlert.monitoring.status,'ENDED_UNRESOLVED');
  assert.equal(token.firstAlert.pendingExit.triggerSequence,15);
  assert.equal(token.firstAlert.exits.length,0);
  assert.equal(token.firstAlert.realizedProxyPnlUsd,0);
  assert.equal(token.paper.exits.length,0);
  for(const file of ['paper-positions','shadow-positions','first-alert-positions','runner-hold-positions']){
   const saved=await snapshot(join(cwd,'.data',file+'.json'));
   assert.equal(saved.positions[0].status,'UNRESOLVED',file);
   assert.equal(saved.positions[0].remainingFraction,1,file);
   assert.equal(saved.positions[0].exits.length,0,file);
   assert.equal(saved.positions[0].pendingExit.coverageGapAfterTrigger,true,file);
  }
  assert.equal((await fetch(process.url+'/api/entries/dismiss',{
   method:'POST',headers:{'content-type':'application/json',
    'x-meme-radar-action':'dismiss-entry'},body:JSON.stringify({mint:MINT})
  })).status,404,'Repeat dismissal is not a second transition');
  // Windows child.kill('SIGTERM') can terminate immediately without executing
  // the child shutdown handler; wait for actual disk persistence before stop.
  // This checks the real append-only receipt, not an in-memory API response.
  const journalDirectory=join(cwd,'.data/journal');
  let journalDurable=false;
  for(let attempt=0;attempt<50;attempt++){
   const files=await readdir(journalDirectory).catch(error=>{
    if(error.code==='ENOENT')return [];
    throw error;
   });
   const data=(await Promise.all(files.filter(n=>n.endsWith('.ndjson'))
    .map(n=>readFile(join(journalDirectory,n),'utf8')))).join('');
   const observed=data.split('\\n').filter(Boolean).map(x=>JSON.parse(x));
   if(['paper_trade','shadow_trade','first_alert_trade','runner_hold_trade']
    .every(type=>observed.some(e=>e.type===type&&e.action==='UNRESOLVED'))){
    journalDurable=true;break;
   }
   await pause(100);
  }
  assert.ok(journalDurable,'Unresolved position events were not durably journaled');
  await stop(process.child);process=null;

  // Final restart must not reopen or re-subscribe a dismissed position.
  process=await start(cwd);
  s=await get(process.url);token=s.tokens.find(t=>t.mint===MINT);
  assert.ok(!token||token.entryDismissed);
  const positions=await snapshot(join(cwd,'.data/first-alert-positions.json'));
  assert.equal(positions.positions[0].status,'UNRESOLVED');
  assert.equal(positions.positions[0].exits.length,0);
  assert.equal(positions.positions[0].realizedProxyPnlUsd,0);
  await stop(process.child);process=null;

  const names=await readdir(join(cwd,'.data/journal'));
  const contents=(await Promise.all(names.filter(n=>n.endsWith('.ndjson'))
   .map(n=>readFile(join(cwd,'.data/journal',n),'utf8')))).join('');
  const events=contents.split('\n').filter(Boolean).map(JSON.parse);
  for(const type of ['paper_trade','shadow_trade','first_alert_trade','runner_hold_trade'])
   assert.equal(events.filter(e=>e.type===type&&e.action==='UNRESOLVED').length,1,type);
  assert.equal(events.filter(e=>e.action==='EXIT').length,0);
 }finally{
  if(process)await stop(process.child);
  await rm(cwd,{force:true,recursive:true});
 }
});
test('restart cancels all interrupted pending entries and never invents a fill',
 {timeout:15000},async()=>{
 const cwd=await fixture({paper:'PENDING_ENTRY',shadow:'PENDING_ENTRY',first:'PENDING_ENTRY'});
 let current=null;
 try{
  current=await start(cwd);
  const s=await get(current.url);
  const t=s.tokens.find(t=>t.mint===MINT);
  assert.ok(!t||t.entryDismissed,'Cancelled entry is no longer pinned');
  assert.equal(s.pipeline.entries,0,'No cancelled paper entries in Entries lane');
  const pins=await snapshot(join(cwd,'.data/entries.json'));
  assert.equal(pins.pins.length,0,'Completed watchlist pin persisted as removed');
  assert.ok(pins.dismissed.includes(MINT),'Retired mint must not re-enter later');
  assert.equal(s.paper.active,0);
  assert.equal(s.firstAlert.open,0);
  for(const kind of ['paper','shadow','first-alert']){
   const saved=await snapshot(join(cwd,'.data',kind+'-positions.json'));
   assert.equal(saved.positions[0].status,'CANCELLED');
   assert.equal(saved.positions[0].entryFdvUsd,null);
   assert.equal(saved.positions[0].realizedProxyPnlUsd,0);
  }
 }finally{
  if(current)await stop(current.child);
  await rm(cwd,{force:true,recursive:true});
 }
});

test('restart retires CLOSED/CANCELLED completed trades without deleting their ledgers',
 {timeout:15000},async()=>{
 const cwd=await fixture({paper:'CLOSED',shadow:'CANCELLED',first:'CLOSED',hold:'CANCELLED'});
 let current=null;
 try{
  current=await start(cwd);
  const s=await get(current.url);
  assert.equal(s.pipeline.entries,0);
  assert.ok(!s.tokens.some(t=>Number.isFinite(t.entryPinnedAt)&&t.mint===MINT));
  const entries=await snapshot(join(cwd,'.data/entries.json'));
  assert.deepEqual(entries.pins,[]);
  assert.ok(entries.dismissed.includes(MINT));
  for(const [file,status] of [['paper-positions','CLOSED'],['shadow-positions','CANCELLED'],
   ['first-alert-positions','CLOSED'],['runner-hold-positions','CANCELLED']]){
   const saved=await snapshot(join(cwd,'.data',file+'.json'));
   assert.equal(saved.positions[0].status,status);
  }
 }finally{
  if(current)await stop(current.child);
  await rm(cwd,{force:true,recursive:true});
 }
});
test('restart keeps Entries pinned if even one strategy remains OPEN',
 {timeout:15000},async()=>{
 const cwd=await fixture({paper:'CLOSED',shadow:'CANCELLED',first:'CLOSED',hold:'OPEN'});
 let current=null;
 try{
  current=await start(cwd);
  const s=await get(current.url);
  const token=s.tokens.find(t=>t.mint===MINT);
  assert.ok(token);
  assert.ok(Number.isFinite(token.entryPinnedAt));
  assert.equal(token.runnerHold.status,'OPEN');
  assert.equal(s.pipeline.entries,1);
 }finally{
  if(current)await stop(current.child);
  await rm(cwd,{force:true,recursive:true});
 }
});
