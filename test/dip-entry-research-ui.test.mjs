import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/dip-entry-research.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/dip-entry-research.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const nodes=new Map();
function node(tag){return {tag,children:[],dataset:{},textContent:'',className:'',
 append(...items){this.children.push(...items)},
 replaceChildren(...items){this.children=items}};}
const document={getElementById(id){
 if(!nodes.has(id))nodes.set(id,node(id));
 return nodes.get(id);
},createElement:node};
const context=vm.createContext({window:{document}});
vm.runInContext(script,context);
const render=context.window.MemeDipEntryResearch.render;
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('DR4 panel is read-only, compact and preserves original three strategy cards',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 assert.ok(html.includes('id="dipEntryResearchPanel"'));
 assert.ok(html.includes('id="dipEntryResearchGroups"'));
 assert.ok(html.includes('href="/api/dip-entry-research?format=csv"'));
 assert.ok(html.includes('NO TRADE AUTHORIZATION'));
 assert.ok(css.includes('@media(max-width:640px)'));
 assert.ok(css.includes('max-height:320px'));
 for(const name of ['dip-entry-research.js','dip-entry-research.css']){
  assert.ok(html.includes('/'+name));
  assert.ok(server.includes("'/"+name+"'"));
 }
 assert.ok(app.includes('MemeDipEntryResearch?.render(state.dipEntryResearch)'));
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
 assert.ok(!script.includes('sendTransaction'));
});
test('DR4 paints three distinct research models and critical rug status without safe or buy actions',()=>{
 const risk={classification:'CRITICAL_FLAGS_OBSERVED',riskFlags:['MINT_AUTHORITY_ACTIVE'],
  unknowns:['EXECUTABLE_SELL_ROUTE_UNVERIFIED'],entryApproved:false};
 const data={at:1800000008000,
  counts:{proposed:1,withinStructureRange:1,
   withCriticalRiskAtReclaim:1,incompleteRiskAtReclaim:0,
   modelsObserved:{FLOW_RECLAIM:1,RETEST_BOUNCE:1,CONTINUATION_BREAK:1}},
  groups:[{id:'g1',mint:MINT,episodeId:'g1',at:1800000001000,
   lastAt:1800000005000,depthPct:25,reclaimFdvUsd:16000,
   sourceSegment:1,status:'COMPLETED',structuralScreen:'WITHIN_EXPERIMENT',
   riskAtReclaim:risk,models:{
    FLOW_RECLAIM:{status:'OBSERVED'},RETEST_BOUNCE:{status:'OBSERVED'},
    CONTINUATION_BREAK:{status:'OBSERVED'}
   }}],
  recentEvents:[{at:1800000005000,mint:MINT,type:'dip_entry_model_observed',
   model:'CONTINUATION_BREAK',observedFdvUsd:17100,
   riskAtObservation:risk}]
 };
 render(data);
 assert.equal(nodes.get('dipEntryCandidates').textContent,'1');
 assert.equal(nodes.get('dipEntryFlowCount').textContent,'1');
 assert.equal(nodes.get('dipEntryRetestCount').textContent,'1');
 assert.equal(nodes.get('dipEntryContinuationCount').textContent,'1');
 assert.equal(nodes.get('dipEntryHazards').textContent,'1');
 const rows=nodes.get('dipEntryResearchGroups').children;
 assert.equal(rows.length,1);
 assert.equal(rows[0].dataset.risk,'CRITICAL_FLAGS_OBSERVED');
 assert.equal(rows[0].children[2].children.length,3);
 assert.equal(rows[0].children[2].children[2].textContent,'CONTINUATION · OBSERVED');
 assert.ok(nodes.get('dipEntryResearchWarning').textContent.includes('No trade approval'));
 const first=rows[0];render(data);
 assert.equal(nodes.get('dipEntryResearchGroups').children[0],first,
  'unchanged state should not rerender DOM rows');
 render({...data,storageWarning:'corrupted checkpoint'});
 assert.ok(nodes.get('dipEntryResearchWarning').textContent.includes('RESEARCH DISABLED'));
 assert.ok(!nodes.get('dipEntryResearchWarning').textContent.includes('SAFE TO BUY'));
});
