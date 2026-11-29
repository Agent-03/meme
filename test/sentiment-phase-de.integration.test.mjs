import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {auditSentimentJournal} from '../sentiment-replay-audit.mjs';
import {streamMarketObservationJournal} from '../market-observations.mjs';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('Phase D/E integration: original strategy decisions capture frozen research-only sentiment and replay stays causal',
 {timeout:27000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-sentiment-phase-de-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',MAX_TRACKED_TOKENS:'8',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let done=false,stdout='';
   const finish=(err,value)=>{
    if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(value);
   };
   const timer=setTimeout(()=>finish(Error('Server startup timeout '+stderr)),10000);
   child.stdout.on('data',buf=>{
    stdout+=String(buf);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',buf=>stderr+=String(buf));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  let state,token;
  for(let i=0;i<135;i++){
   await new Promise(resolve=>setTimeout(resolve,100));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
   if(token?.firstSignal&&
    state.sentimentResearch?.strategies?.firstAlert?.tagged===1&&
    state.sentimentResearch?.strategies?.selectiveV21?.tagged===1&&
    state.sentimentResearch?.strategies?.selectiveFirstAlert?.tagged===1)
    break;
  }
  assert.ok(state?.sentimentResearch,'Missing Phase D report: '+stderr);
  assert.ok(token?.firstSignal,'Mock signal missing');
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.sentimentResearch.entryGate,false);
  assert.equal(state.sentimentResearch.controlsTrading,false);
  assert.equal(state.sentimentResearch.totals.tagged,3);
  assert.equal(state.sentimentResearch.totals.legacy,0);
  const at=token.firstSignal.at;
  const captured=token.firstSignal.sentimentAtSignal;
  assert.ok(captured);
  assert.equal(captured.version,1);
  assert.equal(captured.source,'PHASE_B_OBSERVED_SAMPLE');
  assert.equal(captured.decisionAt,at);
  assert.ok(captured.asOf===null||captured.asOf<=at);
  assert.equal(captured.regime,'UNKNOWN','Partial single-token fixture must not fake broad market sentiment');
  assert.equal(captured.controlsTrading,false);
  const report=await(await fetch(url+'/api/market-sentiment/study')).json();
  for(const key of ['firstAlert','selectiveFirstAlert','selectiveV21']){
   assert.equal(report.strategies[key].tagged,1);
   assert.equal(report.strategies[key].byRegime.UNKNOWN.signals,1);
   assert.equal(report.strategies[key].walkForward.validationStatus,
    'INSUFFICIENT_CLOSED_TRADES');
  }
  const [matrixResponse,decisionsResponse]=await Promise.all([
   fetch(url+'/api/market-sentiment/study?format=csv'),
   fetch(url+'/api/market-sentiment/study?format=csv&scope=decisions')
  ]);
  assert.equal(matrixResponse.status,200);
  assert.equal(decisionsResponse.status,200);
  const matrix=await matrixResponse.text();
  const decisions=await decisionsResponse.text();
  assert.ok(matrix.includes('mean_return_on_stake_pct'));
  assert.ok(decisions.includes('sentiment_asof'));
  assert.ok(decisions.includes(MINT));
  assert.ok(decisions.includes('UNKNOWN'));
  assert.equal((await fetch(url+'/api/market-sentiment/study?format=csv&scope=WRONG')).status,400);
  for(const [key,file]of [
   ['firstAlert','first-alert-positions.json'],
   ['selectiveFirstAlert','selective-first-alert-positions.json'],
   ['selectiveV21','selective-v21-positions.json']
  ]){
   let found;
   for(let i=0;i<20;i++){
    try{
     const saved=JSON.parse(await readFile(join(cwd,'.data',file),'utf8'));
     found=saved.positions.find(p=>p.mint===MINT);
     if(found?.sentimentAtSignal)break;
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,80));
   }
   assert.ok(found?.sentimentAtSignal,'Missing persisted tag in '+key);
   assert.equal(found.sentimentAtSignal.decisionAt,at);
   assert.equal(found.sentimentAtSignal.regime,'UNKNOWN');
  }
  const rows=await(await fetch(url+'/api/trades?strategy=firstAlert')).json();
  const saved=rows.rows.find(p=>p.mint===MINT);
  assert.ok(saved?.sentimentAtSignal);
  assert.equal(saved.sentimentAtSignal.decisionAt,at);
  const historyCsv=await(await fetch(url+'/api/trades?strategy=firstAlert&format=csv')).text();
  assert.ok(historyCsv.includes('sentiment_regime'));
  assert.ok(historyCsv.includes('UNKNOWN'));
  // A replay of journal receipt order validates exactly the frozen field,
  // without recomputing the score from later trades.
  await new Promise(resolve=>setTimeout(resolve,350));
  const audit=await auditSentimentJournal(streamMarketObservationJournal({
   directory:join(cwd,'.data/journal')
  }));
  assert.ok(audit.entrySignals>=1);
  assert.ok(audit.taggedSignals>=1);
  assert.equal(audit.invalidTags,0);
  assert.equal(audit.sequenceGaps,0);
  assert.equal(audit.knownRegimeTags,0);
  assert.ok(audit.unknownTags>=1);
  assert.equal(audit.verifiedCausalTags,audit.taggedSignals);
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
