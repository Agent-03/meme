import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseTokenMetadata,loadTokenMetadata} from '../metadata.mjs';

test('JIGGLE PHYSICS sample preserves image URL without file extension',()=>{
 const input={
  name:'JIGGLE PHYSICS',symbol:'JiggPhat',
  description:"who don't love some juice azz",showName:true,
  image:'https://ipfs.io/ipfs/bafkreig2qpiwhyuqrds3lnibrvrbrvealno6e6cwmkwekthgmp2ykmcuoi',
  createdOn:'https://pump.fun'
 };
 const result=parseTokenMetadata(input);
 assert.equal(result.name,input.name);
 assert.equal(result.symbol,input.symbol);
 assert.equal(result.description,input.description);
 assert.equal(result.image,input.image);
});

test('official Pump.fun coin fallback fills missing metadata',async()=>{
 const mint='11111111111111111111111111111111';
 let fetched;
 const fetcher=async(url)=>{
  fetched=url;
  return {ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify({
    name:'Sample',symbol:'SMP',description:'Sample description',
    image_uri:'https://ipfs.io/ipfs/bafyexample'
  })};
 };
 const result=await loadTokenMetadata('https://unsupported.invalid/coin.json',{mint,fetcher});
 assert.equal(fetched,'https://frontend-api-v3.pump.fun/coins-v2/'+mint);
 assert.equal(result.image,'https://ipfs.io/ipfs/bafyexample');
});

test('dashboard HTML terminates correctly and loads separate frontend assets',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.equal((html.match(/<\/html>/gi)||[]).length,1);
 assert.ok(html.trimEnd().endsWith('</html>'));
 assert.ok(html.includes('src="/app.js"'));
 assert.ok(html.includes('href="/app.css"'));
 for(const id of ['launchList','subscriptionList','entryList','detail'])assert.ok(html.includes('id="'+id+'"'));
 assert.ok(html.includes('NO ORDERS'));
 assert.ok(!html.includes("'+esc("));
});

test('browser frontend parses as JavaScript',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.doesNotThrow(()=>new Function(js));
 assert.ok(js.includes('function avatar('));
 assert.ok(js.includes("function imageUrls("));
 assert.ok(js.includes("img.src=urls[0]"));
 assert.ok(html.includes('id="windowButtons"'));
 assert.ok(html.includes('id="remaining"'));
 assert.ok(html.includes('data-lane-tab="entry"'));
 assert.ok(html.includes('data-lane="entry"'));
 assert.ok(js.includes("t.market?.totals"));
 assert.ok(js.includes("'TOTAL BUY / SELL'"));
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 assert.ok(css.includes('.lane-grid[data-active-lane="entry"]'));
 assert.ok(js.includes("activeLane=button.dataset.laneTab"));
});


test('automation-first dashboard has no landing hero and preserves all three scrollable lanes',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(!html.includes('class="hero"'),'Landing hero should be removed');
 assert.ok(!html.includes('class="stats"'),'Oversized stats cards should be removed');
 for(const id of ['streamStatus','activityFeed','launchList','subscriptionList','entryList']){
  assert.ok(html.includes('id="'+id+'"'),'Missing automation element '+id);
 }
 assert.ok(css.includes('overflow-y:auto'),'Scroll containers must allow vertical wheel scrolling');
 assert.ok(css.includes('overscroll-behavior-y:contain'),'Lane scroll should not leak to page');
 assert.ok(js.includes('function drawLane('),'Stable DOM reconciliation required');
 assert.ok(!js.includes('scroll.replaceChildren(fragment)'),'Do not replace the scroll container during live updates');
 assert.ok(js.includes('function updateNumber('),'Real number animation helper must be present');
 assert.ok(js.includes('duration:105'),'Fast 105ms transitions required');
 assert.ok(js.includes('function observeActivity('),'Ticker must be backed by actual stream state');
 assert.ok(js.includes("function dismissEntry("),'Manual dismissal must remain available');
 assert.ok(css.includes('border-radius:12px'),'Compact rounded token cards required');
 assert.ok(css.includes('prefers-reduced-motion'),'Honor reduced motion preference');
});


test('Update A dashboard exposes setup type, original signal and missed subscription visibility',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(html.includes('id="capacityStatus"'));
 assert.ok(html.includes('early accumulation, valuation-zone breakouts'));
 for(const name of ['EARLY_ACCUMULATION','MOMENTUM_BREAKOUT','SELL_ABSORPTION'])
  assert.ok(script.includes(name),'Setup label missing: '+name);
 for(const field of ['t.firstSignal?.capUsd','firstFiveSecondsUnobserved',
  'confirmationTimeouts','waiting_capacity','capacity.pinnedWaiting'])
  assert.ok(script.includes(field),'Coverage or signal field missing: '+field);
});


test('fast entry/exit dashboard includes 3-second real signals and research-only exit zone',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 assert.ok(html.includes('id="fastSignals"'));
 assert.ok(html.includes('Fast $6K–$10K entries'));
 assert.ok(js.includes('EXIT_ZONE_WATCH'));
 assert.ok(js.includes('POTENTIAL_RUNNER'));
 assert.ok(js.includes('MOMENTUM_WEAKENING'));
 assert.ok(js.includes('function observeActivity('));
 assert.ok(js.includes('buySolPrevious3s'));
 assert.ok(css.includes('.fast-signal-panel'));
 assert.ok(css.includes('.intelligence-badge'));
});


test('paper-only HUD and token details never claim real orders',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 assert.ok(html.includes('id="paperStatus"'));
 assert.ok(js.includes("PAPER ONLY"));
 assert.ok(js.includes('NO LIVE ORDERS'));
 assert.ok(js.includes('paper.entryFdvUsd'));
 assert.ok(js.includes('paper.exits'));
 assert.ok(css.includes('.paper-card-line'));
 assert.ok(css.includes('.paper-detail-panel'));
});


test('untraded Entry cards expose standard and fast failure reasons separately',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(js.includes('paperDiagnostic'));
 assert.ok(js.includes('WATCH ONLY · NO PAPER BUY'));
 assert.ok(js.includes('normalFailures'));
 assert.ok(js.includes('fastFailures'));
 assert.ok(js.includes("paper.route==='FAST_VOLUME'"));
 assert.ok(js.includes('NO PAPER TRADE'));
});
test('backup-first local reset command is guarded, Git ignores the backup, and credentials are preserved',()=>{
 const reset=readFileSync(new URL('../scripts/reset-trading-data.ps1',import.meta.url),'utf8');
 const ignore=readFileSync(new URL('../.gitignore',import.meta.url),'utf8');
 assert.match(reset,/ConfirmReset/);
 assert.match(reset,/Compress-Archive/);
 assert.match(reset,/Remove-Item -LiteralPath \$data/);
 assert.ok(reset.indexOf('Compress-Archive')<reset.indexOf('Remove-Item -LiteralPath $data'),
  'Backup must finish before deletion');
 assert.match(reset,/usage\.json/);
 assert.match(reset,/Get-NetTCPConnection/);
 assert.ok(ignore.includes('backups/'));
 assert.ok(ignore.includes('.env'));
});

test('subscription cards with paper diagnostics do not reference an undefined variable',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const card=js.slice(js.indexOf('function updateCard('),js.indexOf('function drawLane('));
 assert.ok(card.includes('const diagnostic=t.paperDiagnostic'));
 assert.ok(card.includes('diagnostic.normalFailures'));
 assert.ok(card.includes('diagnostic.fastFailures'));
 assert.doesNotMatch(card,/\bdiag\.(?:normalFailures|fastFailures|fdvUsd)\b/);
 assert.ok(js.includes("t.tracking||t.subscriptionStatus==='requested'"));
 assert.ok(js.includes('Trade authentication inactive'));
});

test('shadow comparison and live journal recoveries are visible without claiming actual fills',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(html.includes('id="shadowStatus"'));
 for(const phrase of ['journal.recoveredWrites','state.shadow','t.shadow',
  'triggerFdvUsd','waitMs','postExitTrackingCoverage','entryEvidence','NO ORDERS']){
  assert.ok(js.includes(phrase),'Missing shadow/reliability presentation: '+phrase);
 }
});

test('token detail compares three independent paper strategies side by side',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 assert.ok(html.includes('id="firstAlertStatus"'));
 assert.ok(js.includes("state.firstAlert"));
 assert.ok(js.includes("t.firstAlert"));
 for(const label of ['PRIMARY PAPER','MOMENTUM SHADOW','FIRST ALERT'])
  assert.ok(js.includes(label),'Strategy missing: '+label);
 assert.ok(js.includes('function renderStrategy('));
 assert.ok(css.includes('.strategy-cards{display:grid;grid-template-columns:repeat(3'));
 assert.ok(css.includes('.strategy-compare{grid-column:1/-1'));
});

test('per-token strategy comparison distinguishes FDV proxy from execution quality',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 for(const label of ['EXECUTION UNVERIFIED','HISTORICAL EXECUTION NOT BACKFILLED',
  'POOL MODEL (NOT VERIFIED)','STRESS SCENARIO','TINY REFERENCE TRADES',
  'MODEL ONLY','PROXY P&L']){
  assert.ok(js.includes(label),'Dashboard execution label missing: '+label);
 }
 assert.ok(js.includes('quality.modeledRealizedPnlUsd'));
 assert.ok(js.includes('quality.stressRealizedPnlUsd'));
});

test('Runner Hold remains independent in the six-strategy dashboard',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(js,/renderStrategy\('runnerHold',t\.runnerHold\)/);
 assert.match(js,/SIX STRATEGIES/);
 assert.match(html,/id="runnerHoldStatus"/);
 assert.match(js,/PAIRED/);
});

test('First Runner is displayed as a fifth independent paper strategy',()=>{
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(js,/renderStrategy\('firstRunner',t\.firstRunner\)/);
 assert.match(js,/SIX STRATEGIES/);
 assert.match(html,/id="firstRunnerStatus"/);
 assert.match(js,/FIRST RUNNER SIGNAL/);
});

test('trade history UI displays all six saved ledgers with paging, status filtering and exit-leg drilldown',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 for(const id of ['tradeHistory','historyRows','historyStrategyTabs','historyStatus',
  'historySearch','historyPageSize','historyPrev','historyNext','historyExport'])
  assert.ok(html.includes('id="'+id+'"'),'missing full-ledger UI '+id);
 for(const field of ['/api/trades','HISTORY_STRATEGIES','exitDetails','pendingExit',
  'renderTradeHistory','refreshTradeHistory','selectHistoryStrategy','aria-expanded'])
  assert.ok(js.includes(field),'missing full trade history behavior '+field);
 assert.ok(css.includes('.history-table'));
 assert.ok(css.includes('.history-tabs'));
 assert.ok(html.includes('not only recently visible tokens'));
});
test('Update F dashboard shows complete six-strategy execution-quality scoreboard and warnings',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 for(const id of ['strategyLabRows','strategyLabConfidence','strategyLabNote','strategyLabIntegrity'])
  assert.ok(html.includes('id="'+id+'"'),'missing strategy lab UI '+id);
 for(const field of ['state.strategyLab','modeledClosed','unverifiedClosed',
  'matchedPair','winRatePct','medianHoldMs','hasKnownGaps','renderStrategyLab()'])
  assert.ok(js.includes(field),'missing trustworthy strategy comparison '+field);
 assert.ok(js.includes('NO VERIFIED EXECUTIONS'));
 assert.ok(js.includes('proxy'));
 assert.ok(css.includes('.strategy-lab-table'));
 assert.match(html,/Six-strategy comparison|Five-strategy comparison|Six-strategy paper experiment scoreboard/i);
});
