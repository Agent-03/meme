import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const app=await readFile(new URL('../mi/web/token-app.js',import.meta.url),'utf8');
const css=await readFile(new URL('../mi/web/token-style.css',import.meta.url),'utf8');
const html=await readFile(new URL('../mi/web/token-index.html',import.meta.url),'utf8');
const server=await readFile(new URL('../mi/server.mjs',import.meta.url),'utf8');
test('token-only dashboard keeps existing cards mounted and never replaces full grid every poll',()=>{
 assert.match(app,/grid\.insertBefore\(card,existing\|\|null\)/);
 assert.doesNotMatch(app,/grid\.replaceChildren\(fragment\)/);
 assert.match(app,/if\(key===f\.imageKey\)return/);
 assert.match(app,/img\.onerror=\(\)=>tryImageFallback\(f\)/);
 assert.match(app,/setInterval\(\(\)=>void refresh\(\),3500\)/);
 assert.match(html,/Live <span>tokens\.<\/span>/);
 assert.doesNotMatch(html,/market activity timeline|PROGRAM-WIDE OBSERVATION|Paper P\/L/i);
});
test('compact cards and source-verified labels do not fabricate images or USD valuation',()=>{
 assert.match(css,/grid-template-columns:repeat\(auto-fill,minmax\(255px,1fr\)\)/);
 assert.match(css,/\.avatar\{width:44px;height:44px/);
 assert.match(app,/LAUNCH CAP \(SOL\)/);
 assert.match(app,/PROVIDER ANNOUNCED/);
 assert.match(app,/OBSERVED WATCH TRADES 5M/);
 assert.match(app,/imageAlternates/);
 assert.match(app,/fmtUsd\(m.marketCapUsd\)/);
});
test('watch route never implies trading and live trades are disabled without explicit opt-in',()=>{
 assert.match(server,/MI_WATCH_TRADE_STREAM_ENABLED==='1'/);
 assert.match(server,/onTrade:trade=>tokenRegistry\.receiveWatchedTrade\(trade\)/);
 assert.match(server,/tradeSubscriptionRequested:/);
 assert.match(server,/MI_WATCH_TRADE_DAILY_CAP/);
 assert.doesNotMatch(server,/sendTransaction|sendRawTransaction|buyToken|sellToken/);
});
