import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';

const app=await readFile(new URL('../mi/web/token-app.js',import.meta.url),'utf8');
const css=await readFile(new URL('../mi/web/token-style.css',import.meta.url),'utf8');
const html=await readFile(new URL('../mi/web/token-index.html',import.meta.url),'utf8');
const server=await readFile(new URL('../mi/server.mjs',import.meta.url),'utf8');
test('token-only dashboard keeps existing cards mounted and never replaces full grid every poll',()=>{
 assert.match(app,/grid\.insertBefore\(card,existing\|\|null\)/);
 assert.doesNotMatch(app,/grid\.replaceChildren\(fragment\)/);
 assert.match(app,/if\(key===f\.imageKey&&/);
 assert.match(app,/img\.onerror=\(\)=>tryImageFallback\(f\)/);
 assert.match(app,/const LIVE_REFRESH_MS=100/);
 assert.match(app,/setInterval\(localTick,LIVE_REFRESH_MS\)/);
 assert.match(app,/new EventSource\('\/api\/mi\/live'\)/);
 // PERF instrumentation must preserve the shared 100ms local sampler and avoid idle work.
 assert.match(server,/liveTimer=setInterval\(\(\)=>\{\s*if\(liveClients\.size\)\s*measure\('live snapshot publication',publishLive\)\s*\},100\)/);
 assert.match(server,/clearInterval\(liveTimer\)/);
 assert.match(app,/freshness\(m.at\)/);
 assert.match(app,/freshness\(m.oraclePublishedAt\)/);
 assert.match(html,/Live <span>tokens\.<\/span>/);
 assert.doesNotMatch(html,/market activity timeline|PROGRAM-WIDE OBSERVATION|Paper P\/L/i);
});
test('compact cards and source-verified labels do not fabricate images or USD valuation',()=>{
 assert.match(css,/grid-template-columns:repeat\(auto-fill,minmax\(255px,1fr\)\)/);
 assert.match(css,/\.avatar\{width:44px;height:44px/);
 assert.doesNotMatch(app,/LAUNCH CAP \(SOL\)/);
 assert.match(app,/FDV EST\. \(USD\)/);
 assert.match(app,/PROVIDER ANNOUNCED/);
 assert.match(app,/OBSERVED WALLETS 5M/);
 assert.match(app,/active=1&limit=150/);
 assert.match(css,/\.token-card\[hidden\]\{display:none!important\}/);
 assert.match(app,/imageAlternates/);
 assert.match(app,/fmtUsd\(m.marketCapUsd\)/);
});
test('native watch route is a local preference, and no external market providers run',()=>{
 assert.match(server,/MI_NATIVE_FULL_STREAM==='1'/);
 // Instrumentation wraps, but must still invoke both native ingestion and wallet evidence collection.
 assert.match(server,/onFullTransaction:\(tx,ctx\)=>measure\('live full transaction ingestion',\(\)=>\{\s*native\.ingestTransaction\(tx,ctx\);\s*walletResearch\.acceptTransaction\(tx,ctx\)\s*\}\)/);
 assert.match(server,/const measure=\(label,fn\)=>perf\.time\(label,fn\)/);
 assert.doesNotMatch(server,/LaunchFeed|fetchMarket\(|fetchBuyerActivity\(/);
 assert.match(server,/dexEnabled:false,buyerEnabled:false/);
 assert.match(server,/tradeSubscriptionRequested:/);
 assert.match(server,/MI_WATCH_TRADE_DAILY_CAP/);
 assert.doesNotMatch(server,/sendTransaction|sendRawTransaction|buyToken|sellToken/);
});

test('real card image error advances through candidates and retries without replacing card',()=>{
 const createElement=()=>({dataset:{},children:[],hidden:false,
  append(...nodes){this.children.push(...nodes)},addEventListener(){},
  removeAttribute(name){delete this[name]}});
 const context={document:{createElement},URL,Date};
 runInNewContext(app.slice(0,app.indexOf("for(const button of document.querySelectorAll"))+`
 const card=makeCard({mint:'5'.repeat(44)});
 imageFor(card,{imageUrl:'https://ipfs.io/ipfs/'+'a'.repeat(46),marketImageUrl:'https://cdn.dexscreener.com/cat.png'});
 const f=card._refs;
 if(f.img.loading!=='eager')throw Error('hidden image must initiate load');
 const initial=f.img.src;
 f.img.onerror();
 if(f.imageIndex!==1||f.img.src===initial)throw Error('fallback did not advance');
 while(f.imageIndex<f.candidates.length)f.img.onerror();
 if(!f.imageRetryAt)throw Error('no retry scheduled');
 f.imageRetryAt=1;
 imageFor(card,{imageUrl:initial,marketImageUrl:'https://cdn.dexscreener.com/cat.png'});
 if(f.imageIndex!==0||f.img.src!==initial)throw Error('failed image did not retry');
 f.img.naturalWidth=44;f.img.onload();
 if(card.hidden||f.img.hidden||!f.fallback.hidden)throw Error('successful image hidden');
 `,context);
});
