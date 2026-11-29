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

test('DR2 full server: read-only mint RPC, immutable creator/pool observations, persist audit, unchanged paper accounts',
 {timeout:27000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-dr2-risk-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   TEST_MOCK_DIP_RESEARCH:'1',TEST_MOCK_RUG_RPC:'1',
   DIP_DISCOVERY_ENABLED:'1',DIP_DISCOVERY_SLOTS:'1',
   RUG_RISK_ENABLED:'1',
   RUG_RISK_RPC_URL:'https://mock-rug-rpc.invalid/rpc',
   RUG_RISK_RPC_RECHECK_MS:'180000',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let resolved=false,output='';
   const done=(err,val)=>{
    if(resolved)return;resolved=true;clearTimeout(timer);
    err?reject(err):resolve(val);
   };
   const timer=setTimeout(()=>done(Error('server startup timeout '+stderr)),9500);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)done(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>done(Error('server exited '+code+' '+stderr)));
  });
  let state,risk;
  for(let i=0;i<120;i++){
   await new Promise(resolve=>setTimeout(resolve,120));
   state=await(await fetch(url+'/api/state')).json();
   risk=state.rugRisk;
   if(risk?.counts?.scansCompleted>=1&&
    risk.records.some(x=>x.mint===MINT&&
     x.authority?.status==='VERIFIED_MINT_DATA'))break;
  }
  assert.ok(risk,'DR2 not present in state: '+stderr);
  assert.equal(risk.phase,'DR2_RUG_RISK_INTELLIGENCE');
  assert.equal(risk.rpc.configured,true);
  assert.equal(risk.researchOnly,true);
  assert.equal(risk.controlsTrading,false);
  assert.equal(risk.entryApproved,false);
  assert.equal(risk.counts.scansCompleted,1,
   'Mock read-only RPC should be scanned exactly once; '+JSON.stringify({
    counts:risk.counts,error:risk.records[0]?.lastScanError,
    warnings:risk.storageWarning,stderr}).slice(0,3500));
  assert.ok(state.dipDiscovery.counts.crossings['15000']>=1);
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  const entry=risk.records.find(x=>x.mint===MINT);
  assert.ok(entry);
  assert.equal(entry.riskStatus,'HIGH_RISK');
  assert.ok(entry.riskFlags.includes('MINT_AUTHORITY_ACTIVE'));
  assert.equal(entry.authority.tokenProgram,'SPL_TOKEN');
  assert.equal(entry.authority.freezeAuthority,null);
  assert.equal(entry.holders.top1Pct,20);
  assert.equal(entry.holders.beneficialOwnersResolved,false);
  assert.equal(entry.holders.poolAccountsExcluded,false);
  assert.equal(entry.liquidity.status,'MODEL_ONLY');
  assert.equal(entry.liquidity.executableSellVerified,false);
  assert.equal(entry.entryApproved,false);
  assert.equal(entry.exitVerified,false);
  assert.equal(entry.rugProbability,null);
  assert.ok(entry.unknowns.includes('EXECUTABLE_SELL_ROUTE_UNVERIFIED'));
  assert.ok(!JSON.stringify(risk).includes('mock-rug-rpc.invalid'));
  const api=await(await fetch(url+'/api/rug-risk')).json();
  assert.ok(api.records.find(x=>x.mint===MINT));
  const individual=await(await fetch(url+'/api/rug-risk?mint='+MINT)).json();
  assert.equal(individual.riskStatus,'HIGH_RISK');
  assert.equal((await fetch(url+'/api/rug-risk?mint=INVALID')).status,400);
  assert.equal((await fetch(url+'/api/rug-risk?format=xml')).status,400);
  const csvRes=await fetch(url+'/api/rug-risk?format=csv');
  assert.equal(csvRes.status,200);
  assert.ok(csvRes.headers.get('content-type').includes('text/csv'));
  const csv=await csvRes.text();
  assert.ok(csv.includes('creator_sells_60s_sol'));
  assert.ok(csv.includes('MINT_AUTHORITY_ACTIVE'));
  assert.ok(csv.includes(MINT));
  let saved;
  for(let i=0;i<25;i++){
   try{
    saved=JSON.parse(await readFile(join(cwd,'.data/rug-risk-intelligence.json'),'utf8'));
    if(saved.counts?.scansCompleted>0)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(saved.version,1);
  assert.equal(saved.counts.scansCompleted,1);
  assert.ok(saved.records.some(x=>x.mint===MINT&&
   x.onchain?.authority?.mintAuthority!==null));
  let journalFound=false;
  for(let i=0;i<15;i++){
   try{
    const contents=await readFile(join(cwd,'.data/journal',
     new Date().toISOString().slice(0,10)+'.ndjson'),'utf8');
    journalFound=contents.includes('"type":"rug_risk_snapshot"')&&
     contents.includes('"status":"HIGH_RISK"');
    if(journalFound)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,130));
  }
  assert.equal(journalFound,true,'Must journal the RPC source evidence on receipt');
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
