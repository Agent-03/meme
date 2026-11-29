import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fundedMint='11111111111111111111111111111111';
const legacyMint='22222222222222222222222222222222';
const unresolvedMint='33333333333333333333333333333333';
const ruleSnapshot={entrySlippageBps:100,exitSlippageBps:100,feeBpsPerSide:30};
test('First Alert account survives full server restart: only tagged $50 entries spend cash',
 {timeout:18000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-first-alert-funded-'));
 await mkdir(join(cwd,'.data'),{recursive:true});
 await writeFile(join(cwd,'.env'),
  'FOCUS_MODE=1\nFOCUS_ENTRY_MIN_USD=6000\nFOCUS_ENTRY_MAX_USD=10000\n'+
  'FIRST_ALERT_ACCOUNT_ENABLED=1\nFIRST_ALERT_ACCOUNT_STARTING_USD=1000\n'+
  'FIRST_ALERT_ACCOUNT_ENTRY_USD=50\nFIRST_ALERT_PAPER_STAKE_USD=100\n'+
  'SELECTIVE_V21_ENABLED=1\nPAPER_ACCOUNT_STARTING_USD=1000\n'+
  'PAPER_ACCOUNT_ENTRY_USD=50\n');
 const date=Date.now()-10000;
 const open={mint:fundedMint,status:'OPEN',fundingMode:'FIRST_ALERT_FUNDED_V1',
  openedAt:date,entrySequence:2,entryFdvUsd:6500,
  alertAt:date-200,alertSequence:1,alertFdvUsd:6400,
  stakeUsd:50,units:50/(6500*1.013),remainingFraction:1,
  lastObservedFdvUsd:6500,realizedProxyPnlUsd:0,
  exits:[],pendingExit:{reason:'FIRST_OBSERVED_SELL',
   triggerAt:date+500,triggerSequence:3,triggerFdvUsd:6600},
  ruleSnapshot};
 const unresolved={...open,mint:unresolvedMint,status:'UNRESOLVED',
  pendingExit:null,closedAt:date+1000};
 const legacy={...open,mint:legacyMint,fundingMode:null,status:'CLOSED',
  stakeUsd:100,remainingFraction:0,closedAt:date+1300,
  realizedProxyPnlUsd:40,exits:[{proceedsUsd:140,costBasisUsd:100,
   proxyPnlUsd:40}]};
 await writeFile(join(cwd,'.data','first-alert-positions.json'),
  JSON.stringify({version:1,positions:[open,unresolved,legacy]}));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',MAX_TRACKED_TOKENS:'8',FOCUS_MODE:'0',
   JOURNAL_DIR:join(cwd,'.data','journal')},
  stdio:['ignore','pipe','pipe']});
 let stderr='',base='';
 try{
  base=await new Promise((resolve,reject)=>{
   let done=false,output='';
   const timer=setTimeout(()=>finish(Error('Startup timeout '+stderr)),9000);
   function finish(err,value){if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(value)}
   child.stdout.on('data',buf=>{
    output+=String(buf);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',buf=>stderr+=String(buf));
   child.on('exit',code=>finish(Error('Exited '+code+' '+stderr)));
  });
  const state=await(await fetch(base+'/api/state')).json();
  const a=state.paperAccountFirstAlert;
  assert.equal(state.focus.firstAlert.entryStakeUsd,50,
   'Legacy .env FIRST_ALERT_PAPER_STAKE_USD=100 must not override funded $50 stake');
  assert.equal(a.startingBalanceUsd,1000);
  assert.equal(a.stakeUsd,50);
  assert.equal(a.cashUsd,900);
  assert.equal(a.open,1);
  assert.equal(a.unresolved,1);
  assert.equal(a.pendingExitIntents,1);
  assert.equal(a.unresolvedCostBasisUsd,50);
  assert.equal(a.openCostBasisUsd,50);
  assert.equal(a.estimatedEquityUsd,null);
  assert.equal(a.legacyUnfundedPositions,1);
  assert.equal(a.reconciliationGapUsd,0);
  assert.equal(a.realizedProxyPnlUsd,0);
  assert.equal(state.paperAccountV21.cashUsd,1000);
  assert.ok(state.config.overriddenShellSettings.includes('FOCUS_MODE'));
  const history=await(await fetch(base+'/api/trades?strategy=firstAlert')).json();
  assert.equal(history.rows.find(p=>p.mint===fundedMint).isAccountFunded,true);
  assert.equal(history.rows.find(p=>p.mint===legacyMint).isAccountFunded,false);
  assert.ok((await(await fetch(base+'/api/trades?strategy=firstAlert&format=csv')).text())
   .includes('FIRST_ALERT_FUNDED_V1'));
  // No migrations or rewriting to 'fund' legacy comparison positions.
  const ledger=JSON.parse(await readFile(join(cwd,'.data','first-alert-positions.json'),'utf8'));
  assert.equal(ledger.positions.find(p=>p.mint===legacyMint).fundingMode,null);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(1500)]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
