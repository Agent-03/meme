import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/sentiment-study.css',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/sentiment-study.js',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
function node(tag){
 return {tag,children:[],className:'',dataset:{},textContent:'',
  append(...items){this.children.push(...items)},
  replaceChildren(...items){this.children=items}
 };
}
const dom=new Map();
const document={
 getElementById(id){if(!dom.has(id))dom.set(id,node(id));return dom.get(id)},
 createElement:node
};
const context=vm.createContext({window:{document}});
vm.runInContext(script,context);
const ui=context.window.MemeSentimentStudy;

test('Phase D/E assets are served, unique and retain the existing three strategy cards',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length);
 for(const asset of ['sentiment-study.js','sentiment-study.css']){
  assert.ok(html.includes('/'+asset));
  assert.ok(server.includes("'/"+asset+"'"));
 }
 assert.ok(html.includes('id="sentimentRegimeStudy"'));
 assert.ok(html.includes('id="sentimentStudyCards"'));
 assert.ok(html.includes('scope=decisions'));
 assert.ok(app.includes('MemeSentimentStudy?.render(state.sentimentResearch)'));
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.ok(css.includes('@media(max-width:660px)'));
 assert.ok(css.includes('grid-template-columns:repeat(3,minmax(0,1fr))'));
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
});
test('market sentiment matrix paints three original strategy cohorts with four separate regimes',()=>{
 const box=(label,key)=>({
  label,tagged:2,legacyUntagged:3,
  overall:{closed:1,winRatePct:50,realizedProxyPnlUsd:-10,
   meanReturnOnStakePct:-20,closedSequenceMaxDrawdownR:.2},
  byRegime:Object.fromEntries(['BULLISH','BEARISH','TRANSITION','UNKNOWN'].map(x=>
   [x,{signals:1,closed:1,wins:1,realizedProxyPnlUsd:x==='BULLISH'?10:-2,
    winRatePct:50,meanReturnOnStakePct:4,
    capturedRunners:0,observedRunners:1,observedRunnerCapturePct:0}])),
  walkForward:{validationClosed:1,validationStatus:'INSUFFICIENT_CLOSED_TRADES'}
 });
 const state={
  totals:{tagged:6,knownRegime:3,legacy:9,invalid:0},
  strategies:{
   firstAlert:box('FIRST ALERT'),
   selectiveFirstAlert:box('SELECTIVE 2.0'),
   selectiveV21:box('SELECTIVE 2.1')
  }
 };
 ui.render(state);
 const rows=dom.get('sentimentStudyCards').children;
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(x=>x.dataset.strategy),
  ['firstAlert','selectiveFirstAlert','selectiveV21']);
 for(const card of rows){
  assert.equal(card.children[2].children.length,4);
  assert.deepEqual(card.children[2].children.map(x=>x.dataset.regime),
   ['BULLISH','BEARISH','TRANSITION','UNKNOWN']);
 }
 assert.ok(dom.get('sentimentStudyCoverage').textContent.includes('6 new tagged'));
 assert.ok(dom.get('sentimentStudyValidation').textContent.includes('0 / 3'));
 ui.render(state);
 assert.equal(dom.get('sentimentStudyCards').children[0],rows[0],
  'Identical API state must not rebuild cards or cause flashing');
});
