import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/dip-strategy-lab.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/dip-strategy-lab.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const elements=new Map();
function element(tag){return {tag,children:[],dataset:{},textContent:'',className:'',
 append(...parts){this.children.push(...parts)},
 replaceChildren(...parts){this.children=parts}}}
const document={
 getElementById(id){if(!elements.has(id))elements.set(id,element(id));
  return elements.get(id)},
 createElement:element
};
const context=vm.createContext({window:{document}});
vm.runInContext(script,context);
const render=context.window.MemeDipStrategyLab.render;
const names=['FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'];
test('DR6 assets are compact, served, have unique IDs and preserve three original cards',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.ok(html.includes('id="dipStrategyLabPanel"'));
 assert.ok(html.includes('href="/api/dip-paper?format=csv"'));
 assert.ok(html.includes('href="/api/dip-research-analysis?format=csv"'));
 assert.ok(html.includes('href="/api/dip-forward-validation?format=csv"'));
 assert.ok(html.includes('NO REAL ORDERS'));
 assert.ok(css.includes('@media(max-width:650px)'));
 assert.ok(css.includes('max-height:330px'));
 assert.ok(server.includes("'/dip-strategy-lab.js'"));
 assert.ok(server.includes("'/dip-strategy-lab.css'"));
 assert.ok(app.includes('MemeDipStrategyLab?.render(state)'));
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
 assert.ok(!script.includes('sendTransaction'));
});
test('model-only returns, incomplete exits and quarantined validation are clearly distinguished',()=>{
 const acct=Object.fromEntries(names.map(m=>[m,{
  startingCashUsd:1000,cashUsd:950,currentOpen:1,
  closed:0,currentUnresolved:0,blocked:0,
  modeledClosedNetUsd:0,modeledClosedStressNetUsd:0
 }]));
 const data={
  dipPaper:{metrics:{modeledEntries:3,modeledClosed:0,blocked:1,unresolved:0},
   accounts:acct,positions:[{mint:'A'.repeat(40)+'pump',
    model:names[0],status:'OPEN',stakeUsd:50,
    entryAt:1800000000000,terminalReason:null,
    modeledNetUsd:null,stressNetUsd:null}]},
  dipResearch:{models:names.map(m=>({
   model:m,closed:0,blocked:0,unresolved:0,meanNetUsd:null,
   meanStressNetUsd:null,bootstrapStressMean:{lower95Usd:null},
   maxModeledDrawdownPct:null
  }))},
  dipForward:{lockedAt:1800000000000,configHash:'abc123',
   quarantinedReason:'DR5_EVENT_STREAM_GAP',
   models:Object.fromEntries(names.map(m=>[m,{
    model:m,status:'QUARANTINED',acceptedClosed:0,distinctUtcDays:0,
    modeledEntryCoveragePct:null,gates:{minimumClosed:false}
   }]))}
 };
 render(data);
 assert.equal(elements.get('dipPaperEntries').textContent,'3');
 assert.equal(elements.get('dipPaperUnresolved').textContent,'0');
 assert.equal(elements.get('dipPaperAccountGrid').children.length,3);
 assert.equal(elements.get('dipPaperPositions').children.length,1);
 assert.equal(elements.get('dipPaperPositions').children[0].dataset.status,'OPEN');
 assert.equal(elements.get('dipStrategyResearchRows').children.length,3);
 assert.equal(elements.get('dipForwardGates').children.length,3);
 assert.ok(elements.get('dipForwardRegistration').textContent.includes('QUARANTINED'));
 assert.ok(elements.get('dipStrategyCaveat').textContent.includes('MODEL ONLY'));
 assert.ok(!elements.get('dipPaperPositions').children[0].textContent.includes('BUY NOW'));
 const original=elements.get('dipPaperAccountGrid').children[0];
 render(data);
 assert.equal(elements.get('dipPaperAccountGrid').children[0],original);
});
