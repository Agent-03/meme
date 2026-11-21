import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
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
