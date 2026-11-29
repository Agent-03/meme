import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/dip-discovery.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/dip-discovery.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const dom=new Map();
function element(tag){
 return {tag,children:[],dataset:{},textContent:'',className:'',
  append(...nodes){this.children.push(...nodes)},
  replaceChildren(...nodes){this.children=nodes}};
}
const document={
 getElementById(id){if(!dom.has(id))dom.set(id,element(id));return dom.get(id)},
 createElement:element
};
const context=vm.createContext({window:{document}});
vm.runInContext(script,context);
const ui=context.window.MemeDipDiscovery;
test('DR1 HTML and JS assets remain standalone and do not remove trading strategy cards',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
 assert.equal(ids.length,new Set(ids).size);
 for(const asset of ['dip-discovery.js','dip-discovery.css'])
  assert.ok(server.includes("'/"+asset+"'"));
 assert.ok(html.includes('id="dipDiscoveryPanel"'));
 assert.ok(html.includes('id="dipDiscoveryList"'));
 assert.ok(html.includes('href="#dipDiscoveryPanel"'));
 assert.ok(html.includes('href="/api/dip-discovery?format=csv"'));
 assert.ok(app.includes('MemeDipDiscovery?.render(state.dipDiscovery)'));
 assert.ok(css.includes('@media(max-width:560px)'));
 assert.ok(html.includes('NO LIVE ORDERS'));
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
});
test('DR1 UI paints observed tokens without inventing verified rug or buy signals',()=>{
 const t={
  mint:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump',
  name:'Alpha Moon',symbol:'AM',latestBand:'30K_60K',
  lastObservedFdvUsd:35000,peakObservedFdvUsd:40000,
  eligible:true,coverageStatus:'CONFIRMED',coverageGaps:1,
  segmentDrawdownPct:12.5,lastCoveredAt:1800000000000,
  crossings:{15000:{at:1800000000000},30000:{at:1800000001000},
   60000:null,100000:null}
 };
 const data={enabled:true,phase:'DR1_HIGH_CAP_DISCOVERY',
  counts:{observedHighCap:1,eligible:1,interruptions:1,
   crossings:{15000:1,30000:1,60000:0,100000:0}},
  subscription:{selected:1},tokens:[t],recovery:{incomplete:false}};
 ui.render(data);
 assert.equal(dom.get('dipObserved').textContent,'1');
 assert.equal(dom.get('dip15').textContent,'1');
 const rows=dom.get('dipDiscoveryList').children;
 assert.equal(rows.length,1);
 assert.equal(rows[0].dataset.coverage,'CONFIRMED');
 assert.equal(rows[0].dataset.eligible,'true');
 assert.equal(rows[0].children[0].children[0].textContent,'Alpha Moon');
 assert.ok(dom.get('dipDiscoveryWarning').textContent.includes('NO PAPER ENTRY')===false);
 assert.ok(dom.get('dipDiscoveryWarning').textContent.includes('No paper entries'));
 ui.render(data);
 assert.equal(dom.get('dipDiscoveryList').children[0],rows[0]);
 ui.render({...data,storageWarning:'invalid checksum'});
 assert.ok(dom.get('dipDiscoveryWarning').textContent.includes('DISCOVERY DISABLED'));
});
