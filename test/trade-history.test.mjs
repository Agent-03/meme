import test from 'node:test';
import assert from 'node:assert/strict';
import {HISTORY_STRATEGIES,normalizeTradeHistoryQuery,tradeHistoryRow,
 listTradeHistory,tradeHistoryCsv} from '../trade-history.mjs';
const mint=id=>(id+'11111111111111111111111111111111111').slice(0,44);
const at=1730000000000;
const pos=(m,extra={})=>({
 mint:m,status:'CLOSED',openedAt:at,closedAt:at+1000,
 signalAt:at-100,entrySequence:4,entryFdvUsd:3500,stakeUsd:100,
 realizedProxyPnlUsd:45,
 exits:[{at:at+800,reason:'TAKE_PROFIT_1',observedFdvUsd:4800,
  triggerFdvUsd:4600,fraction:.7,proxyPnlUsd:20,
  triggerSequence:5,observedSequence:6},
  {at:at+1000,reason:'TRAIL',observedFdvUsd:6000,
  triggerFdvUsd:5500,fraction:.3,proxyPnlUsd:25,
  triggerSequence:7,observedSequence:8}],...extra
});
const maps=()=>({
 primary:new Map([[mint('A'),pos(mint('A'))],
  [mint('B'),pos(mint('B'),{status:'OPEN',closedAt:null,exits:[],
   pendingExit:{reason:'STOP',triggerAt:at+400,triggerSequence:5,
    triggerFdvUsd:3400},realizedProxyPnlUsd:0})]]),
 shadow:new Map([[mint('A'),pos(mint('A'),{realizedProxyPnlUsd:-30})]]),
 firstAlert:new Map([[mint('C'),pos(mint('C'),{status:'CANCELLED',
  openedAt:null,entryFdvUsd:null,closedAt:at+500,exits:[],realizedProxyPnlUsd:0})]]),
 selectiveFirstAlert:new Map([[mint('G'),pos(mint('G'),{status:'CANCELLED',
  openedAt:null,closedAt:at+200,entryFdvUsd:null,exits:[],realizedProxyPnlUsd:0,
  filterReasons:['INSUFFICIENT_THREE_SECOND_BUYS']})]]),
 runnerHold:new Map([[mint('D'),pos(mint('D'),{status:'UNRESOLVED',
  openedAt:at+200,exits:[],realizedProxyPnlUsd:0})]]),
 firstRunner:new Map([[mint('E'),pos(mint('E'),{status:'PENDING_ENTRY',
  openedAt:null,closedAt:null,entryFdvUsd:null,exits:[],realizedProxyPnlUsd:0})]]),
 earlyCap:new Map([[mint('F'),pos(mint('F'),{realizedProxyPnlUsd:120})]])
});
test('all-strategy history reads ALL saved maps, including cancelled, open and pending',()=>{
 const result=listTradeHistory(maps());
 assert.equal(HISTORY_STRATEGIES.length,9);
 assert.equal(result.total,8);
 assert.deepEqual(Object.values(result.byStrategy).map(x=>x.total),[2,1,1,1,1,1,1,0]);
 assert.equal(result.byStrategy.primary.open,1);
 assert.equal(result.byStrategy.firstAlert.cancelled,1);
 assert.equal(result.byStrategy.firstRunner.pending,1);
 assert.equal(result.executionVerified,false);
 assert.equal(result.rows.length,8);
 assert.equal(result.rows.find(x=>x.mint===mint('A')&&x.strategy==='primary').exitCount,2);
});
test('filter by strategy and status and search for archived mint, symbol or name',()=>{
 const tokens=new Map([[mint('A'),{name:'🚀 Rocket Research',symbol:'RKT'}]]);
 assert.equal(listTradeHistory(maps(),{query:{strategy:'primary',status:'CLOSED'},
  tokens}).total,1);
 assert.equal(listTradeHistory(maps(),{query:{status:'OPEN'}}).total,1);
 assert.equal(listTradeHistory(maps(),{query:{search:'rocket'},tokens}).total,2);
 assert.equal(listTradeHistory(maps(),{query:{search:'rkt'},tokens}).total,2);
 assert.equal(listTradeHistory(maps(),{query:{search:mint('C').slice(0,8)}}).total,1);
 assert.equal(listTradeHistory(maps(),{query:{strategy:'primary',search:'rocket'},tokens}).total,1);
 assert.equal(listTradeHistory(maps(),{query:{search:'not-here'}}).total,0);
 assert.equal(listTradeHistory(maps(),{query:{strategy:'earlyCap'}}).rows[0].strategy,
  'earlyCap');
});
test('pagination never silently truncates saved ledgers or mixes independent positions',()=>{
 const d=maps();
 d.primary=new Map(Array.from({length:137},(_,i)=>{
  const m='M'+String(i).padStart(4,'0');
  return [m,pos(m,{openedAt:at+i*1000,signalAt:at+i*1000-100})];
 }));
 const q={strategy:'primary',page:3,limit:50};
 const page=listTradeHistory(d,{query:q});
 assert.equal(page.total,137);
 assert.equal(page.pages,3);
 assert.equal(page.rows.length,37);
 assert.equal(page.rows[0].mint,'M0036');
 const first=listTradeHistory(d,{query:{strategy:'primary',page:1,limit:50}});
 const second=listTradeHistory(d,{query:{strategy:'primary',page:2,limit:50}});
 assert.equal(new Set([...first.rows,...second.rows,...page.rows].map(x=>x.mint)).size,137);
});
test('read-only history never mutates positions or executes trades',()=>{
 const d=maps(),a=d.primary.get(mint('A'));
 const before=JSON.stringify(a);
 const row=tradeHistoryRow('primary',a);
 assert.equal(row.exitDetails.length,2);
 assert.equal(row.exitDetails[0].fraction,.7);
 assert.equal(row.exitDetails[1].proxyPnlUsd,25);
 listTradeHistory(d,{query:{strategy:'all'}});
 tradeHistoryCsv(d,{query:{strategy:'primary'}});
 assert.equal(JSON.stringify(a),before);
});
test('CSV exports all positions and every individual exit leg, not current page only',()=>{
 const d=maps();
 d.primary=new Map(Array.from({length:120},(_,i)=>[
  'token'+i,pos('token'+i,{signalAt:at+i*1000,openedAt:at+i*1000})
 ]));
 const csv=tradeHistoryCsv(d,{query:{strategy:'primary',page:2,limit:25}});
 const lines=csv.trim().split('\r\n');
 assert.equal(lines.length,1+120*3);
 assert.ok(csv.includes('EXIT_1'));
 assert.ok(csv.includes('EXIT_2'));
 assert.ok(csv.includes('position_realized_proxy_pnl_usd'));
 assert.ok(!csv.includes('token1189'));
});
test('CSV escapes hostile spreadsheet text and excludes unselected strategies',()=>{
 const d=maps(),name='=HYPERLINK("https://example.com","X")';
 const csv=tradeHistoryCsv(d,{query:{strategy:'primary'},
  tokens:new Map([[mint('A'),{name}]])});
 assert.ok(csv.includes("'=HYPERLINK("),'formula must be prefixed with apostrophe');
 assert.ok(!csv.includes('EARLY CAP SNIPER'));
 const filter=tradeHistoryCsv(d,{query:{strategy:'primary',status:'OPEN'}});
 assert.ok(filter.includes('EXIT_INTENT'));
 assert.ok(!filter.includes('EXIT_1'));
});
test('rejects invalid paging, search and strategy before scanning ledgers',()=>{
 for(const q of [{strategy:'madeup'},{status:'BORKED'},{limit:9999},
  {limit:0},{page:-1},{page:1.25},{search:'z'.repeat(121)}]){
  assert.throws(()=>listTradeHistory(maps(),{query:q}),RangeError);
 }
 assert.deepEqual(normalizeTradeHistoryQuery({}),{
  strategy:'all',status:'ALL',page:1,limit:50,search:''
 });
});
