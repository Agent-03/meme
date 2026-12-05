import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const get=path=>readFile(new URL('../mi/web/observer/'+path,import.meta.url),'utf8');
const [html,js,css]=await Promise.all(['index.html','app.js','style.css'].map(get));
test('observer keeps the seven sections and never references legacy live endpoints',()=>{
 for(const name of ['Market Observation','Data Selection','Live Acquisition','Decision Trace','Wallet Intelligence','Evidence Archive','Entity State'])assert.ok(html.includes(name));
 assert.equal((html.match(/<section class="panel/g)||[]).length,7);
 assert.match(js,/const BASE='\/api\/mi\/'/);
 assert.doesNotMatch(js,/innerHTML|sendTransaction|sendRawTransaction|https?:\/\/|method:\s*['"]POST/);
 assert.match(js,/participants\/assessment/);
 assert.match(js,/hot-tokens\?canonical=1/);
 assert.match(css,/grid-column:span 3/);
 assert.match(css,/grid-column:span 2/);
});
test('missing or unavailable responses do not become zero live counters',()=>{
 assert.match(js,/return r\?\.ok\?r\.data\?\?\{\}:\{\}/);
 assert.match(js,/scenarioResult=null/);
 assert.match(html,/Historical audit facts, not live counters/);
 assert.match(html,/Independent|independent ownership/);
});
