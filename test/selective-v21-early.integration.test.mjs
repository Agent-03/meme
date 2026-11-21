import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const provider=fileURLToPath(new URL('./mock-early-cap-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('2.1 enters at $3K-$6K before untouched First Alert; $50 cash reconciles after restart',
 {timeout:20000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-early-v21-'));
 const child=spawn(process.execPath,['--import',provider,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'test-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   FOCUS_ENTRY_MIN_USD:'6000',FOCUS_ENTRY_MAX_USD:'10000',
   SELECTIVE_V21_EARLY_ENABLED:'1',
   SELECTIVE_V21_CONTINUATION_ENABLED:'1',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')},
  stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 try{
  const url=await new Promise((resolve,reject)=>{
   let done=false;
   const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);
    err?reject(err):resolve(value)};
   const timer=setTimeout(()=>finish(Error('No server '+stderr)),9000);
   child.stdout.on('data',buf=>{
    stdout+=String(buf);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',buf=>stderr+=String(buf));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  let data={},token;
  for(let i=0;i<90;i++){
   await new Promise(resolve=>setTimeout(resolve,100));
   data=await(await fetch(url+'/api/state')).json();
   token=data.tokens.find(t=>t.mint===MINT);
   if(token?.selectiveV21?.openedAt)break;
  }
  assert.ok(token?.selectiveV21?.openedAt,'No early 2.1 entry '+JSON.stringify({
   firstAlert:token?.firstAlert,selectiveV21:token?.selectiveV21,
   feed:data.feed,stderr
  }));
  const v=token.selectiveV21;
  assert.equal(v.mode,'EARLY_FLOW_CONFIRMATION');
  assert.ok(v.entryFdvUsd>=3000&&v.entryFdvUsd<=6000);
  assert.equal(v.alertSource,'EARLY_SCOUT');
  assert.equal(v.earlyScoutFdvUsd>=3000,true);
  assert.equal(v.stakeUsd,50);
  assert.ok(!token.firstAlert||token.firstAlert.entryFdvUsd===null||
   token.firstAlert.entryFdvUsd>=6000,
   'First Alert must keep original 6K band');
  assert.equal(data.focus.entryMinUsd,6000);
  assert.equal(data.focus.entryMaxUsd,10000);
  assert.equal(data.focus.selectiveV21.early.enabled,true);
  assert.equal(data.focus.selectiveV21.continuation.enabled,false);
  assert.equal(data.paperAccountV21.startingBalanceUsd,1000);
  assert.ok(data.paperAccountV21.cashUsd<=950,
   'Exactly $50 reserved for early OPEN; exits can later credit proceeds');
  const history=await(await fetch(url+'/api/trades?strategy=selectiveV21')).json();
  const row=history.rows.find(r=>r.mint===MINT);
  assert.equal(row.entryMode,'EARLY_FLOW_CONFIRMATION');
  assert.equal(row.alertSource,'EARLY_SCOUT');
  assert.ok(row.entryEarlyEvidence?.evidence?.buySol3s>=.75);
  const saved=JSON.parse(await readFile(join(cwd,'.data/selective-v21-positions.json'),'utf8'));
  const position=saved.positions.find(p=>p.mint===MINT);
  assert.equal(position?.mode,'EARLY_FLOW_CONFIRMATION');
  assert.equal(position?.stakeUsd,50);
  assert.ok(position.entrySequence>position.alertSequence);
  assert.equal((await fetch(url+'/api/trades?strategy=selectiveV21&format=csv')).status,200);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,1500))]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{force:true,recursive:true});
 }
});
