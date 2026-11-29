import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/dip-structure.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/dip-structure.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const nodes=new Map();
function n(tag){
 return {tag,children:[],dataset:{},className:'',textContent:'',
  append(...items){this.children.push(...items)},
  replaceChildren(...items){this.children=items}
 };
}
const document={
 getElementById(id){if(!nodes.has(id))nodes.set(id,n(id));return nodes.get(id)},
 createElement:n
};
const context=vm.createContext({window:{document}});
vm.runInContext(script,context);
const ui=context.window.MemeDipStructure;

test('DR3 is compact and served on the existing Dip Reclaim lab; original strategy cards untouched',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
 assert.equal(new Set(ids).size,ids.length);
 for(const asset of ['dip-structure.js','dip-structure.css']){
  assert.ok(html.includes('/'+asset));
  assert.ok(server.includes("'/"+asset+"'"));
 }
 assert.ok(html.includes('id="dipStructurePanel"'));
 assert.ok(html.includes('id="dipStructureRecords"'));
 assert.ok(html.includes('id="dipStructureEvents"'));
 assert.ok(html.includes('href="/api/dip-structure?format=csv"'));
 assert.ok(app.includes('MemeDipStructure?.render(state.dipStructure)'));
 assert.ok(css.includes('@media(max-width:650px)'));
 assert.ok(css.includes('max-height:340px'));
 assert.ok(html.includes('RESEARCH ONLY · NO ENTRIES'));
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.ok(!script.includes('sendTransaction'));
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
});
test('DR3 renders active stages, risk as-of and four depth counts, without trading prompts',()=>{
 const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
 const data={enabled:true,phase:'DR3_ADVANCED_PULLBACK_RECOGNITION',
  counts:{impulses:2,episodes:1,reclaims:1,collapses:0,
   coveredObservations:23,interruptions:0,
   depthObservations:{10:1,15:1,20:1,30:0}},
  tokens:[{
   mint,name:'Mock Runner',symbol:'MOCK',lastAt:1800000000000,
   stage:'STABILIZING_PRICE',sourceSegment:1,
   lastFdvUsd:16200,impulseHighFdvUsd:20000,
   activeEpisode:{maxDepthPct:24,reboundPct:6.6}
  }],
  recentEvents:[{
   id:1,type:'dip_reclaim_observed',mint,at:1800000000000,
   reboundPct:6.6,riskAsOf:{status:'HIGH_RISK'}
  }]
 };
 ui.render(data);
 assert.equal(nodes.get('dipStructureImpulses').textContent,'2');
 assert.equal(nodes.get('dipDepth10').textContent,'1');
 assert.equal(nodes.get('dipDepth30').textContent,'0');
 assert.ok(nodes.get('dipStructureCoverage').textContent.includes('23 covered prices'));
 assert.equal(nodes.get('dipStructureRecords').children.length,1);
 assert.equal(nodes.get('dipStructureRecords').children[0].dataset.stage,'STABILIZING_PRICE');
 assert.equal(nodes.get('dipStructureEvents').children.length,1);
 assert.equal(nodes.get('dipStructureEvents').children[0].dataset.event,'dip_reclaim_observed');
 assert.ok(nodes.get('dipStructureEvents').children[0].children[1]
  .children[1].textContent.includes('HIGH_RISK'));
 const first=nodes.get('dipStructureRecords').children[0];
 ui.render(data);
 assert.equal(nodes.get('dipStructureRecords').children[0],first);
 ui.render({...data,storageWarning:'JSON checksum invalid'});
 assert.ok(nodes.get('dipStructureWarning').textContent.includes('DISABLED'));
 assert.ok(nodes.get('dipStructureWarning').textContent.includes('not overwritten'));
});
