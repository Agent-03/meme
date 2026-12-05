import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const get=path=>readFile(new URL('../mi/web/observer/'+path,import.meta.url),'utf8');
const [html,js,css]=await Promise.all(['index.html','app.js','style.css'].map(get));
import {snapshot,changes,volume,safeImage} from '../mi/web/observer/ecosystem.mjs';
test('observer keeps the seven sections and never references legacy live endpoints',()=>{
 for(const name of ['Market Observation','Data Selection','Live Acquisition','Decision Trace','Wallet Intelligence','Evidence Archive','Entity State'])assert.ok(html.includes(name));
 assert.equal((html.match(/<section class="panel/g)||[]).length,7);
 assert.match(js,/const BASE='\/api\/mi\/'/);
 assert.doesNotMatch(js,/innerHTML|sendTransaction|sendRawTransaction|https?:\/\/|method:\s*['"]POST/);
 assert.match(js,/participants\/assessment/);
 assert.match(js,/tokens\?limit=500/);
 assert.match(css,/grid-column:span 3/);
 assert.match(css,/grid-column:span 2/);
});
test('missing or unavailable responses do not become zero live counters',()=>{
 assert.match(js,/return r\?\.ok\?r\.data\?\?\{\}:\{\}/);
 assert.match(js,/scenarioResult=null/);
 assert.match(html,/Historical audit facts, not live counters/);
 assert.match(html,/Independent|independent ownership/);
});

test('ecosystem uses the current seven panels, two live lanes and full paginated registry',()=>{
 for(const id of ['observedTokens','qualifiedTokens','registryRows','flowSearch','flowSort'])assert.ok(html.includes('id="'+id+'"'));
 assert.match(css,/prefers-reduced-motion/);
});
const token=(mint,active)=>({mint,active});
const response=(tokens,at=1000)=>({ok:true,data:{tokens,total:tokens.length,status:{healthy:true,snapshotAtMs:at,visibleTokens:tokens.length,qualifiedTokens:tokens.filter(t=>t.active).length,indexedTokens:100,cursor:10}}});
test('snapshot rejects stale or incomplete data rather than generating false transitions',()=>{
 assert.equal(snapshot(response([token('a',true)]),22000),null);
 const r=response([token('a',true)]);r.data.total=2;assert.equal(snapshot(r,1000),null);
 assert.equal(snapshot(response([token('a',true),token('a',false)]),1000),null);
 assert.equal(snapshot({ok:false},1000),null);
});
test('qualification, reversal, arrival and expiry follow only actual membership changes',()=>{
 const a=snapshot(response([token('a',false),token('b',true),token('c',false)]),1000);
 const b=snapshot(response([token('a',true),token('b',false),token('d',true)],2000),2000);
 assert.deepEqual(changes(a.map,b.map).map(x=>[x.mint,x.kind]),[['a','QUALIFIED'],['b','RETURNED_TO_OBSERVATION'],['d','ENTER_VIEW'],['c','LEFT_VIEW']]);
 assert.deepEqual(changes(b.map,b.map),[]);
});
test('volume distinguishes observed partial volume from missing and zero',()=>{
 assert.deepEqual(volume({windows:{'5m':{volumeUsd:0}}}),{value:0,partial:false});
 assert.deepEqual(volume({windows:{'5m':{volumeUsd:null,observedPricedVolumeUsd:40,buys:2,sells:1,unpricedTrades:1}}}),{value:40,partial:true});
 assert.deepEqual(volume({windows:{'5m':{volumeUsd:null,observedPricedVolumeUsd:0,buys:2,sells:0,unpricedTrades:2}}}),{value:null,partial:false});
});
test('images use existing allowlisted metadata gateways, never arbitrary origins',()=>{
 assert.ok(safeImage('https://pump.mypinata.cloud/ipfs/example'));
 for(const x of ['http://ipfs.io/ipfs/x','https://localhost/a','https://ipfs.io.evil.test/a','https://user@ipfs.io/a','https://ipfs.io/a?x=1','data:image/png;base64,x'])assert.equal(safeImage(x),null);
});

test('token images keep a laid-out lazy loading placeholder',()=>{assert.match(css,/img\[data-ready="false"\]\{opacity:0\}/)});
