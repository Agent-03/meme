import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventJournal,extractChainOrder,tradeRecord,launchRecord} from '../journal.mjs';
import {streamJournal,replayMint} from '../replay.mjs';

const MINT='So11111111111111111111111111111111111111112';
test('append-only journal survives restart, splits UTC dates and preserves event order',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-'));
 try{
  const day=Date.UTC(2026,10,20,23,59,59),next=day+2000;
  const j=new EventJournal({directory:dir,flushSize:2,flushMs:10});
  j.append({type:'launch',mint:MINT,at:day,signature:'SIG1',slot:null});
  j.append({type:'trade',mint:MINT,at:day+300,side:'buy',wallet:'A',sol:0.4,capSol:60,solUsd:150,signature:'SIG2'});
  j.append({type:'trade',mint:MINT,at:next,side:'sell',wallet:'B',sol:0.1,capSol:65,solUsd:150,signature:'SIG3'});
  const status=await j.close();
  assert.equal(status.written,3);
  assert.equal(status.dropped,0);assert.equal(status.lastError,null);
  const first=await readFile(join(dir,'2026-11-20.ndjson'),'utf8');
  const second=await readFile(join(dir,'2026-11-21.ndjson'),'utf8');
  assert.equal(first.trim().split('\n').length,2);
  assert.equal(second.trim().split('\n').length,1);
  const history=[];for await(const e of streamJournal({directory:dir,mint:MINT}))history.push(e);
  assert.deepEqual(history.map(e=>e.type),['launch','trade','trade']);
  const replay=await replayMint(MINT,{directory:dir,asOf:next+600000});
  assert.equal(replay.observations.trades,2);
  assert.equal(replay.valuation.peakObservedUsd,9750);
  assert.equal(replay.observations.signatures,2);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('slot and transaction position remain null unless actually supplied by provider',()=>{
 assert.deepEqual(extractChainOrder({signature:'SIG'}),{slot:null,txIndex:null,ixIndex:null,blockTime:null});
 assert.deepEqual(extractChainOrder({slot:123,txIndex:7,ixIndex:2,blockTime:1730000000}),
  {slot:123,txIndex:7,ixIndex:2,blockTime:1730000000});
 const event={mint:MINT,txType:'buy',traderPublicKey:'WALLET',signature:'AAA'};
 const norm={side:'buy',wallet:'WALLET',sol:.1,capSol:70,tokenAmount:100,signature:'AAA'};
 const item=tradeRecord(event,norm,MINT,10000,150);
 assert.equal(item.slot,null);
 assert.equal(item.txIndex,null);
 assert.equal(item.capSol,70);
 assert.equal(launchRecord({...event,name:'Coin'},9000,150).slot,null);
});
test('journal explicitly reports unrecorded events on bounded queue overflow',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-cap-'));
 try{
  const j=new EventJournal({directory:dir,flushSize:100,maximumQueue:1,flushMs:100000});
  assert.equal(j.append({type:'launch',mint:MINT,at:2000}),true);
  assert.equal(j.append({type:'trade',mint:MINT,at:2001}),false);
  assert.equal(j.status().complete,false);
  assert.equal(j.status().dropped,1);
  assert.equal((await j.close()).written,1);
 }finally{await rm(dir,{recursive:true,force:true})}
});

test('Windows EBUSY retries recover with zero unflushed events and clear degraded state',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-lock-'));
 try{
  let attempts=0;
  const j=new EventJournal({directory:dir,flushSize:25,flushMs:100000,
   retryLimit:3,retryBaseMs:1,sleepFn:async()=>{},
   appendFileFn:async(...args)=>{
    if(++attempts<=2)throw Object.assign(Error('file temporarily locked'),{code:'EBUSY'});
    return appendFile(...args);
   }});
  j.append({type:'trade',mint:MINT,at:2000});
  const final=await j.close();
  assert.equal(attempts,3);
  assert.equal(final.writeFailures,2);
  assert.equal(final.retryAttempts,2);
  assert.equal(final.recoveredWrites,1);
  assert.equal(final.queued,0);
  assert.equal(final.complete,true);
  const content=await readFile(join(dir,'1970-01-01.ndjson'),'utf8');
  assert.equal(content.trim().split('\n').length,1);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('failure on second UTC day requeues only unconfirmed suffix without repeating first day',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-days-'));
 try{
  let locked=true;
  const j=new EventJournal({directory:dir,flushSize:100,flushMs:100000,
   retryLimit:0,appendFileFn:async(path,...rest)=>{
    if(path.endsWith('2026-11-21.ndjson')&&locked)
     throw Object.assign(Error('disk busy'),{code:'EBUSY'});
    return appendFile(path,...rest);
   }});
  const start=Date.UTC(2026,10,20,23,59,59);
  j.append({type:'launch',mint:MINT,at:start});
  j.append({type:'trade',mint:MINT,at:start+2000});
  assert.equal(await j.flush(),false);
  assert.equal(j.status().complete,false);
  assert.equal(j.status().written,1);
  assert.equal(j.status().queued,1);
  locked=false;
  assert.equal(await j.flush(),true);
  const done=await j.close();
  assert.equal(done.complete,true);
  assert.equal(done.written,2);
  assert.equal((await readFile(join(dir,'2026-11-20.ndjson'),'utf8')).trim().split('\n').length,1);
  assert.equal((await readFile(join(dir,'2026-11-21.ndjson'),'utf8')).trim().split('\n').length,1);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('inflight events count against queue capacity during slow disk writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-inflight-'));
 let release;
 const gate=new Promise(resolve=>release=resolve);
 try{
  const j=new EventJournal({directory:dir,flushSize:1,maximumQueue:1,flushMs:100000,
   appendFileFn:async(...args)=>{await gate;return appendFile(...args)}});
  assert.equal(j.append({type:'launch',mint:MINT,at:1000}),true);
  assert.equal(j.append({type:'trade',mint:MINT,at:1001}),false);
  release();
  const result=await j.close();
  assert.equal(result.dropped,1);
  assert.equal(result.complete,false);
 }finally{release();await rm(dir,{recursive:true,force:true})}
});

test('journal health is not the same as all pending observations flushed',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-health-'));
 try{
  const j=new EventJournal({directory:dir,flushSize:100,flushMs:100000});
  assert.equal(j.status().healthy,true);
  assert.equal(j.status().fullyFlushed,true);
  assert.equal(j.status().hasKnownGaps,false);
  j.append({type:'launch',mint:MINT,at:1000});
  const pending=j.status();
  assert.equal(pending.healthy,true);
  assert.equal(pending.complete,true,'legacy complete stays compatible');
  assert.equal(pending.fullyFlushed,false);
  assert.equal(pending.buffered,1);
  const done=await j.close();
  assert.equal(done.healthy,true);
  assert.equal(done.fullyFlushed,true);
  assert.equal(done.buffered,0);
  assert.equal(done.hasKnownGaps,false);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('journal reports inflight activity and permanent dropped gaps separately',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-journal-flight-'));
 let release;
 const gate=new Promise(resolve=>release=resolve);
 try{
  const j=new EventJournal({directory:dir,flushSize:1,maximumQueue:1,
   flushMs:100000,appendFileFn:async(...args)=>{await gate;return appendFile(...args)}});
  assert.equal(j.append({type:'trade',mint:MINT,at:1000}),true);
  assert.equal(j.status().healthy,true);
  assert.equal(j.status().fullyFlushed,false);
  assert.equal(j.status().inflight,1);
  assert.equal(j.append({type:'trade',mint:MINT,at:1001}),false);
  const lost=j.status();
  assert.equal(lost.hasKnownGaps,true);
  assert.equal(lost.healthy,false);
  assert.equal(lost.fullyFlushed,false);
  release();
  const closed=await j.close();
  assert.equal(closed.hasKnownGaps,true);
  assert.equal(closed.fullyFlushed,false);
  assert.equal(closed.written,1);
 }finally{release();await rm(dir,{recursive:true,force:true})}
});
