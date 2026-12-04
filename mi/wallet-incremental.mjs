// Incremental observed quality: changed wallet/mint/quote groups only.
import assert from 'node:assert/strict';
import {rawFifo} from './category5-raw-fifo.mjs';
import {walletQuality,assertRefreshProgress} from './wallet-trading-intelligence.mjs';
export const SERVICE_VERSION='CATEGORY5-WALLET-SERVICE-1';
export const groupKey=r=>JSON.stringify([r.wallet,r.mint,r.quoteSymbol]);
const outcomeKey=o=>JSON.stringify([o.mint,o.quote]);
const raw=x=>typeof x==='string'&&/^\d+$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const sorted=rows=>rows.slice().sort((a,b)=>a.slot-b.slot||a.eventKey.localeCompare(b.eventKey));
const sum=(rows,f)=>rows.reduce((a,b)=>a+f(b),0n);
const clone=x=>structuredClone(x);
const add=(a,k,v)=>a[k]=(a[k]??0)+v;
export function seedWallet(p,q,rowid){
 assert(p.wallet===q.wallet&&p.observations===q.observations,'seed membership mismatch');
 const groups=new Map();
 for(const o of p.outcomes){const k=outcomeKey(o),a=groups.get(k)??[];a.push(o);groups.set(k,a)}
 const strict=q.nativeEvidence?{labels:q.nativeEvidence.labels,strict:q.nativeEvidence.strict,strictAfterWindowFailedFeesLamports:q.nativeEvidence.afterWindowFailedFeesLamports,activity:q.nativeEvidence.activity}:null;
 const b=p.behavior??{},r=p.research??{};
 const behavior={fixedSizing:{byQuote:b.fixedSizing?.byQuote??[]},holding:{median:b.holding?.median??null},entryTiming:{median:b.entryTiming?.median??null},diversification:{distinctMints:b.diversification?.distinctMints??null},frequency:{transactionsPerMinute:b.frequency?.transactionsPerMinute??null}};
 const research={systematic:r.systematic===true,fast:r.fast===true};
 const state={wallet:p.wallet,observations:p.observations,rawFlows:clone(p.rawFlows),groups,behavior,research,behaviorAsOfRowid:rowid,strict};
 const rebuilt=qualityFromState(state);
 assert(JSON.stringify(rebuilt.quotes)===JSON.stringify(q.quotes)&&rebuilt.excludedRole===q.excludedRole,'seed quality does not reproduce');
 return state;
}
export function qualityFromState(s){
 const outcomes=[...s.groups.values()].flat(),byQuote={};
 for(const quote of Object.keys(s.rawFlows)){
  const rows=outcomes.filter(o=>o.quote===quote);
  byQuote[quote]={matched:rows.length,cost:sum(rows,o=>BigInt(o.costRaw)).toString(),proceeds:sum(rows,o=>BigInt(o.proceedsRaw)).toString()};
 }
 return {...walletQuality({wallet:s.wallet,observations:s.observations,rawFlows:s.rawFlows,rawLedger:{byQuote},outcomes,behavior:s.behavior,research:s.research},s.strict),behaviorAsOfRowid:s.behaviorAsOfRowid,behaviorRefreshScope:'SEED_PROFILE_ONLY_NOT_INCREMENTALLY_REESTIMATED'};
}
function verifyRow(r){
 assert(safe(r.rowid)&&r.rowid>0&&safe(r.slot)&&safe(r.chainAt)&&r.chainAt>0&&safe(r.receiptId)&&r.receiptId>0&&['SOL','USDC'].includes(r.quoteSymbol)&&['buy','sell'].includes(r.side)&&raw(r.baseRaw)&&raw(r.quoteRaw)&&BigInt(r.baseRaw)>0n&&BigInt(r.quoteRaw)>0n&&typeof r.eventKey==='string'&&typeof r.wallet==='string'&&typeof r.mint==='string','invalid canonical delta row');
}
function flowDelta(rows){
 const a={};for(const r of rows){verifyRow(r);const k=r.quoteSymbol,x=a[k]??={buyCount:0,sellCount:0,buyBase:'0',sellBase:'0',buyQuote:'0',sellQuote:'0'};x[r.side+'Count']++;for(const [name,v] of [['Base',r.baseRaw],['Quote',r.quoteRaw]])x[r.side+name]=(BigInt(x[r.side+name])+BigInt(v)).toString()}
 return a;
}
export function buildGroupPatch(rows,priorRowid,targetRowid,state){
 assert(rows.length>0&&safe(priorRowid)&&safe(targetRowid)&&targetRowid>priorRowid,'invalid group bounds');
 const first=rows[0],k=groupKey(first),ids=new Set();
 for(const r of rows){verifyRow(r);assert(groupKey(r)===k&&r.rowid<=targetRowid&&!ids.has(r.eventKey),'duplicate or foreign group row');ids.add(r.eventKey)}
 const old=rows.filter(r=>r.rowid<=priorRowid),delta=rows.filter(r=>r.rowid>priorRowid);
 assert(delta.length>0,'group has no new evidence');
 const oldOut=sorted(rawFifo(old).outcomes),retained=sorted(state?.groups.get(JSON.stringify([first.mint,first.quoteSymbol]))??[]);
 assert(JSON.stringify(oldOut)===JSON.stringify(retained),'historical group outcome prefix mismatch');
 const priorMaxSlot=old.reduce((a,x)=>Math.max(a,x.slot),0);
 return {wallet:first.wallet,mint:first.mint,quote:first.quoteSymbol,deltaEvents:delta.length,deltaKeys:delta.map(r=>r.eventKey).sort(),deltaFlows:flowDelta(delta),outcomes:sorted(rawFifo(rows).outcomes),lateOrSameSlotRows:old.length?delta.filter(r=>r.slot<=priorMaxSlot).length:0};
}
export function applyPatches(states,patches,expectedEvents){
 const changed=new Map(),groups=new Set(),ids=new Set();let events=0;
 for(const p of patches){
  const k=JSON.stringify([p.wallet,p.mint,p.quote]);assert(!groups.has(k)&&safe(p.deltaEvents)&&p.deltaEvents>0&&p.deltaKeys.length===p.deltaEvents,'invalid or duplicate patch');groups.add(k);
  for(const id of p.deltaKeys){assert(!ids.has(id),'duplicate delta identity');ids.add(id)}
  const x=p.deltaFlows[p.quote];assert(Object.keys(p.deltaFlows).length===1&&x&&safe(x.buyCount)&&safe(x.sellCount)&&x.buyCount+x.sellCount===p.deltaEvents&&['buyBase','sellBase','buyQuote','sellQuote'].every(k=>raw(x[k])),'invalid patch flow');
  assert(p.outcomes.every(o=>o.mint===p.mint&&o.quote===p.quote),'foreign patch outcome');
  let s=changed.get(p.wallet);
  if(!s){const a=states.get(p.wallet);s=a?{...a,rawFlows:clone(a.rawFlows),groups:new Map(a.groups)}:{wallet:p.wallet,observations:0,rawFlows:{},groups:new Map(),behavior:{},research:{},behaviorAsOfRowid:null,strict:null};changed.set(p.wallet,s)}
  const f=s.rawFlows[p.quote]??={buyCount:0,sellCount:0,buyBase:'0',sellBase:'0',buyQuote:'0',sellQuote:'0'};
  for(const side of ['buy','sell']){f[side+'Count']+=x[side+'Count'];for(const a of ['Base','Quote'])f[side+a]=(BigInt(f[side+a])+BigInt(x[side+a])).toString()}
  s.observations+=p.deltaEvents;s.groups.set(JSON.stringify([p.mint,p.quote]),p.outcomes);events+=p.deltaEvents;
 }
 assert(events===expectedEvents,'delta event conservation mismatch');
 const qualities=new Map();for(const [w,s] of changed){const q=qualityFromState(s);if(states.has(w))assertRefreshProgress(qualityFromState(states.get(w)),q);qualities.set(w,q)}
 for(const [w,s] of changed)states.set(w,s);
 return qualities;
}
// A refresh is only available after its durable publication and a later local
// projection anchor. No quality learned from a window can describe that window.
export function activationAllowed(pending,window){
 return !!pending&&window.lower>pending.anchor.latestSlot&&window.checkpoint.cursor>=pending.anchor.checkpoint.cursor&&window.observedAtMs>=pending.anchor.observedAtMs;
}
export function validateJournalRecord(record,seq,hash){
 assert(record.version===SERVICE_VERSION&&record.sequence===seq&&record.previousArtifactSha256===hash&&['REFRESH','ACTIVATION','WINDOW'].includes(record.kind),'journal chain mismatch');
}
