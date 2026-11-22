import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../public/terminal-dashboard.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/terminal-theme.css',import.meta.url),'utf8');
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const context=vm.createContext({});
vm.runInContext(source,context);
const ui=context.MemeTerminalDashboard;
const first={startingBalanceUsd:1000,estimatedEquityUsd:950,
 realizedProxyPnlUsd:-30,open:2,closed:20,wins:8,
 openCostBasisUsd:70,unresolvedCostBasisUsd:10};
const selective={startingBalanceUsd:1000,estimatedEquityUsd:1075,
 realizedProxyPnlUsd:75,open:1,closed:10,wins:6,
 openCostBasisUsd:40,unresolvedCostBasisUsd:0};
const snapshot={paperAccountFirstAlert:first,paperAccountV21:selective,
 feed:{status:'HEALTHY'},capacity:{confirmed:12,slots:20},
 mode:'LIVE',tokens:[]};

test('mock-inspired replacement retains actual three strategies and token lanes',()=>{
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.equal((html.match(/class="funded-accounts"/g)||[]).length,1);
 for(const id of ['neoActivityFeed','paperEquityChart','neoEquity',
  'neoRealized','neoWinRate','neoOpen','neoFeedStatus',
  'marketSentimentPanel','paperAccounts','focusFeedFirstAlert',
  'focusFeedSelectiveFirstAlert','focusFeedSelectiveV21',
  'launchList','subscriptionList','entryList','assetDrawer']){
  assert.ok(html.includes('id="'+id+'"'),'Missing UI field '+id);
 }
 const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(new Set(ids).size,ids.length,'Duplicate dashboard id');
 assert.ok(css.includes('.neo-top-grid'));
 assert.ok(css.includes('.neo-activity-feed'));
 assert.ok(css.includes('@media(max-width:750px)'));
});

test('all frontend scripts and CSS are served by the existing server',()=>{
 for(const path of ['sentiment-timeline.js','terminal-dashboard.js','terminal-theme.css']){
  assert.ok(html.includes('/'+path));
  assert.ok(server.includes("'/"+path+"'"),'Unserved static asset '+path);
 }
 assert.doesNotThrow(()=>new Function(source));
 assert.ok(!html.includes('id="neoWalletBalance"'));
 assert.ok(!html.includes('id="neoPumpFees"'));
});

test('combined account summary counts only funded First Alert and Selective 2.1',()=>{
 const m=ui.summary(snapshot);
 assert.equal(m.starting,2000);
 assert.equal(m.equity,2025);
 assert.equal(m.realized,45);
 assert.equal(m.wins,14);
 assert.equal(m.closed,30);
 assert.ok(Math.abs(m.winRate-46.666666666666664)<.00001);
 assert.equal(m.open,3);
 assert.equal(m.exposure,120);
 assert.equal(m.feedStatus,'HEALTHY');
 assert.equal(m.covered,12);
});

test('no synthetic equity, win rates or P&L if account state is incomplete',()=>{
 const partial=ui.summary({paperAccountFirstAlert:first,
  paperAccountV21:{startingBalanceUsd:1000,estimatedEquityUsd:null,
   realizedProxyPnlUsd:null,closed:null,wins:null}});
 assert.equal(partial.equity,null);
 assert.equal(partial.realized,null);
 assert.equal(partial.winRate,null);
 assert.equal(ui.summary({}).equity,null);
});

test('activity rows use actual received entries without synthetic transactions',()=>{
 const events=ui.activity({tokens:[{mint:'SAMPLE',symbol:'EXAMPLE'}],
  activity:[
   {type:'trade',at:10000,mint:'SAMPLE',side:'buy',sol:1.25,
    wallet:'should-never-be-present',signature:'private'},
   {type:'market_sentiment_transition',at:9000,from:'UNKNOWN',to:'BEARISH'},
   {type:'launch',at:8000,mint:'SAMPLE'},
   {type:'injected_fake_trade',at:11000,mint:'SAMPLE'}
  ]});
 assert.equal(events.length,3);
 assert.equal(events[0].kind,'BUY');
 assert.equal(events[0].symbol,'EXAMPLE');
 assert.equal(events[0].detail,'1.25 SOL observed');
 assert.equal(events[1].kind,'SENTIMENT');
 assert.equal(events[2].kind,'LAUNCH');
 assert.ok(!JSON.stringify(events).includes('should-never-be-present'));
 assert.ok(!JSON.stringify(events).includes('private'));
});

test('paper balance chart uses event time and excludes future / missing marks',()=>{
 const plot=ui.chartPoints([
  {at:1_000_000,value:2000},
  {at:1_015_000,value:2040},
  {at:1_100_000,value:null},
  {at:1_100_001,value:2100},
  {at:1_200_001,value:2200}
 ],{now:1_200_000,window:300_000});
 assert.equal(plot.points.length,3);
 assert.equal(plot.points[0].value,2000);
 assert.equal(plot.points[1].value,2040);
 assert.equal(plot.points[2].value,2100);
 // Null marks and future points must not be treated as balance observations.
});

test('backend activity payload is bounded and does not publish wallet/transaction secrets',()=>{
 assert.ok(server.includes('dashboardActivity.length>80'));
 assert.ok(server.includes('dashboardActivity.slice(-60).reverse()'));
 const block=server.slice(server.indexOf('dashboardActivity.push({'),
  server.indexOf('if(dashboardActivity.length>80)'));
 assert.ok(!block.includes('event.wallet'));
 assert.ok(!block.includes('event.signature'));
 assert.ok(!block.includes('event.apiKey'));
});


test('activity log shows only the ten newest eligible observed events',()=>{
 const events=Array.from({length:22},(_,i)=>({
  id:22-i,type:'trade',at:1700000000000-i*1000,
  mint:'SAMPLE',side:'buy',sol:.5
 }));
 const sample=ui.activity({activity:events,tokens:[]});
 assert.equal(sample.length,10);
 assert.deepEqual(Array.from(sample,e=>e.id),[22,21,20,19,18,17,16,15,14,13]);
 assert.equal(sample[0].kind,'BUY');
 assert.ok(css.includes('.neo-activity-feed{min-height:290px'));
 assert.ok(css.includes('@keyframes neo-activity-pop'));
 assert.ok(css.includes('.neo-event-row.neo-event-pop{animation:none}'),
  'Reduced-motion preference must disable the pop animation');
 assert.ok(html.includes('LAST 10 RECEIVED EVENTS'));
 assert.ok(server.includes('id:++dashboardActivitySequence'),
  'Every received server event must have a stable identity even with duplicate timestamps');
});

test('activity feed adds only one event at a time and preserves old row nodes',()=>{
 function node(tag){
  return {
   tag,className:'',dataset:{},attributes:{},children:[],scrollTop:0,
   textContent:'',parentElement:{dataset:{}},
   get lastElementChild(){return this.children.at(-1)||null},
   prepend(...children){this.children.unshift(...children)},
   removeChild(child){
    const i=this.children.indexOf(child);
    assert.ok(i>=0);this.children.splice(i,1);return child;
   },
   append(...children){this.children.push(...children)},
   replaceChildren(...children){this.children=children},
   setAttribute(key,value){this.attributes[key]=String(value)},
   addEventListener(){ }
  };
 }
 const nodes=new Map();
 const doc={
  getElementById(id){if(!nodes.has(id))nodes.set(id,node(id));return nodes.get(id)},
  createElement:node,createElementNS(_ns,name){return node(name)},
  querySelectorAll(){return []}
 };
 const timers=new Map();let nextTimer=0;
 const frame={document:doc,
  setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{fn,ms});return id},
  clearTimeout(id){timers.delete(id)}
 };
 function tick(){
  const [id,task]=timers.entries().next().value||[];
  assert.ok(task,'expected an activity animation timer');
  timers.delete(id);task.fn();return task.ms;
 }
 vm.runInNewContext(source,frame);
 const dashboard=frame.MemeTerminalDashboard;
 const feed=doc.getElementById('neoActivityFeed');
 const events=Array.from({length:12},(_,i)=>({
  id:12-i,type:'trade',at:1700000000000,mint:'SAMPLE',
  side:'buy',sol:.5
 }));
 const state={...snapshot,connected:false,journal:{runId:'run-a'},activity:events};
 dashboard.render(state);
 assert.equal(feed.children.length,10);
 assert.equal(feed.children[0].dataset.activityKey,'event:12');
 assert.equal(doc.getElementById('neoActivityCount').textContent,'10 / 10 LATEST');
 assert.ok(feed.children.every(x=>!x.className.includes('neo-event-pop')),
  'Initial hydration should not animate old events');
 const original=feed.children[0];
 dashboard.render(state);
 assert.equal(feed.children[0],original,'Identical refresh must not rebuild DOM rows');
 assert.equal(timers.size,0);

 // A batch of two must insert only the older arrival first.
 const next=[{...events[0],id:14},{...events[0],id:13},...events];
 dashboard.render({...state,activity:next});
 assert.equal(feed.children.length,10);
 assert.equal(feed.children[0].dataset.activityKey,'event:13');
 assert.equal(feed.children[1],original,'Existing row must retain its node');
 assert.equal(feed.children.filter(x=>x.className.includes('neo-event-pop')).length,1);
 assert.equal(timers.size,1);
 dashboard.render({...state,activity:next});
 assert.equal(feed.children[1],original,'Repeat poll must not re-render existing rows');
 assert.equal(timers.size,1,'Repeat poll must not schedule extra animations');
 assert.equal(tick(),220);
 assert.equal(feed.children[0].dataset.activityKey,'event:14');
 assert.equal(feed.children[1].dataset.activityKey,'event:13');
 assert.equal(feed.children[2],original);
 assert.equal(feed.children.length,10);

 // One more timer clears the active animation slot.
 assert.equal(tick(),220);
 assert.equal(timers.size,0);
 dashboard.render({...state,activity:next});
 assert.equal(timers.size,0);
 assert.equal(feed.children[2],original);

 // Arrival after animation becomes a single new row, not a full refresh.
 const latest=[{...events[0],id:15},...next];
 dashboard.render({...state,activity:latest});
 assert.equal(feed.children[0].dataset.activityKey,'event:15');
 assert.equal(feed.children[1].dataset.activityKey,'event:14');
 assert.equal(feed.children.length,10);
});

test('collector restart clears pending events and prevents cross-run mixed activity',()=>{
 function node(tag){
  return {tag,className:'',dataset:{},children:[],textContent:'',
   scrollTop:0,
   get lastElementChild(){return this.children.at(-1)||null},
   append(...a){this.children.push(...a)},
   prepend(...a){this.children.unshift(...a)},
   removeChild(x){this.children.splice(this.children.indexOf(x),1)},
   replaceChildren(...a){this.children=a},
   addEventListener(){},setAttribute(){}
  };
 }
 const nodes=new Map(),timers=new Map();
 const doc={getElementById(id){if(!nodes.has(id))nodes.set(id,node(id));return nodes.get(id)},
  createElement:node,createElementNS(_,n){return node(n)},querySelectorAll(){return []}};
 let seq=0;
 const frame={document:doc,
  setTimeout(fn){const id=++seq;timers.set(id,fn);return id},
  clearTimeout(id){timers.delete(id)}
 };
 vm.runInNewContext(source,frame);
 const ui=frame.MemeTerminalDashboard;
 const initial={...snapshot,connected:false,journal:{runId:'A'},
  activity:[{id:80,type:'launch',at:1700000000000,mint:'M'}]};
 ui.render(initial);
 ui.render({...initial,activity:[
  {id:82,type:'launch',at:1700000000200,mint:'M'},
  {id:81,type:'launch',at:1700000000100,mint:'M'},
  ...initial.activity
 ]});
 assert.equal(timers.size,1);
 const feed=doc.getElementById('neoActivityFeed');
 ui.render({...initial,journal:{runId:'B'},activity:[
  {id:1,type:'launch',at:1700000010000,mint:'NEW'}
 ]});
 assert.equal(timers.size,0);
 assert.equal(feed.children.length,1);
 assert.equal(feed.children[0].dataset.activityKey,'event:1');
 assert.ok(!feed.children[0].className.includes('neo-event-pop'));
 ui.render({...initial,journal:{runId:'B'},activity:[]});
 assert.equal(feed.children[0].dataset.activityKey,'event:1',
  'Temporary empty refresh must not erase already rendered events');
});

test('activity pop uses only opacity and position, never background flashing',()=>{
 const keyframe=css.slice(css.indexOf('@keyframes neo-activity-pop'),
  css.indexOf('@media(prefers-reduced-motion:reduce)',
   css.indexOf('@keyframes neo-activity-pop')));
 assert.ok(keyframe.includes('opacity:0'));
 assert.ok(keyframe.includes('translateY'));
 assert.ok(!keyframe.includes('background'));
 assert.ok(!keyframe.includes('box-shadow'));
 assert.ok(!keyframe.includes('animation-delay'));
 assert.ok(css.includes('.neo-event-row.neo-event-pop{animation:none}'));
});
