import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/rug-risk.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/rug-risk.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const nodes=new Map();
function el(tag){return {tag,children:[],dataset:{},className:'',textContent:'',
 append(...n){this.children.push(...n)},
 replaceChildren(...n){this.children=n}};}
const doc={getElementById(id){
 if(!nodes.has(id))nodes.set(id,el(id));
 return nodes.get(id);
},createElement:el};
const ctx=vm.createContext({window:{document:doc}});
vm.runInContext(script,ctx);
const render=ctx.window.MemeRugRisk.render;
test('DR2 dashboard assets render inside DR1 without extra trading buttons',()=>{
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
 assert.equal(ids.length,new Set(ids).size);
 for(const name of ['rug-risk.js','rug-risk.css']){
  assert.ok(html.includes('/'+name));
  assert.ok(server.includes("'/"+name+"'"));
 }
 assert.ok(html.includes('id="rugRiskRecords"'));
 assert.ok(html.includes('id="rugRiskPanelTitle"'));
 assert.ok(html.includes('href="/api/rug-risk?format=csv"'));
 assert.ok(app.includes('MemeRugRisk?.render(state.rugRisk)'));
 assert.ok(css.includes('@media(max-width:560px)'));
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.doesNotThrow(()=>new Function(script));
 assert.doesNotThrow(()=>new Function(app));
 assert.ok(!script.includes('sendTransaction'));
});
test('DR2 renders HIGH_RISK and unknowns without ever showing a SAFE label',()=>{
 const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
 const data={enabled:true,phase:'DR2_RUG_RISK_INTELLIGENCE',
  counts:{highRisk:1,caution:0,incomplete:1,noCriticalFlagsObserved:0,
   scansCompleted:1,scansFailed:0},
  rpc:{configured:true,invalidUrl:false},
  records:[{
   mint,riskStatus:'HIGH_RISK',
   riskFlags:['MINT_AUTHORITY_ACTIVE'],cautions:[],
   unknowns:['EXECUTABLE_SELL_ROUTE_UNVERIFIED'],
   authority:{status:'VERIFIED_MINT_DATA',mintAuthority:'ABC',
    freezeAuthority:null,tokenProgram:'SPL_TOKEN'},
   holders:{top1Pct:20},flow:{creatorSellSol:1.5},
   liquidity:{reserveQuoteUsd:2000}
  }]
 };
 render(data);
 assert.equal(nodes.get('rugRiskHigh').textContent,'1');
 assert.equal(nodes.get('rugRiskUnknown').textContent,'1');
 assert.equal(nodes.get('rugRiskRecords').children.length,1);
 assert.equal(nodes.get('rugRiskRecords').children[0].dataset.risk,'HIGH_RISK');
 assert.ok(nodes.get('rugRiskRecords').children[0].children[1].children[0]
  .textContent.includes('HIGH RISK'));
 assert.ok(nodes.get('rugRiskCaveat').textContent.includes('All Dip Reclaim entries remain DISABLED'));
 const first=nodes.get('rugRiskRecords').children[0];
 render(data);
 assert.equal(nodes.get('rugRiskRecords').children[0],first);
 render({...data,rpc:{configured:false,invalidUrl:false}});
 assert.ok(nodes.get('rugRiskRpcStatus').textContent.includes('not configured'));
 assert.ok(!nodes.get('rugRiskRpcStatus').textContent.includes('SAFE'));
});
