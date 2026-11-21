import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {canAutoRemoveEntry} from '../entry-lifecycle.mjs';

test('entry remains visible before any paper attempt',()=>{
 assert.equal(canAutoRemoveEntry([]),false);
 assert.equal(canAutoRemoveEntry([null,undefined]),false);
});
test('entry retires after closed or cancelled attempts, including mixed outcomes',()=>{
 assert.equal(canAutoRemoveEntry([{status:'CLOSED'}]),true);
 assert.equal(canAutoRemoveEntry([{status:'CANCELLED'}]),true);
 assert.equal(canAutoRemoveEntry([{status:'CLOSED'},{status:'CANCELLED'},null]),true);
});
test('entry is retained when any strategy needs observation or has unresolved execution',()=>{
 for(const status of ['PENDING_ENTRY','OPEN','UNRESOLVED',null,'UNKNOWN']){
  assert.equal(canAutoRemoveEntry([{status:'CLOSED'},{status}]),false,status);
 }
});
test('subscription list excludes entries without cancelling their underlying streams',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.ok(js.includes('!entryMints.has(t.mint)'));
 assert.ok(server.includes('const entryRetired=autoRetireCompletedEntry(t.mint,now)'));
 assert.ok(server.includes('for(const mint of [...pinnedEntries.keys()])autoRetireCompletedEntry(mint,at)'));
 assert.ok(server.includes('dismissedEntries.add(mint)'));
});
