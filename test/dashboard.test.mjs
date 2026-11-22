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


test('three strategy cards show First Alert, Selective 2.0 and Selective 2.1 without tables',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 for(const id of ['focusEngine','focusFeedFirstAlert','focusFeedSelectiveV21',
  'focusFeedSelectiveFirstAlert','focusBand','focusCoverage','focusIntegrity'])
  assert.ok(html.includes('id="'+id+'"'),'Missing focused UI '+id);
 assert.equal((html.match(/class="focus-card"/g)||[]).length,3);
 assert.ok(!html.includes('id="strategyLabRows"'));
 assert.ok(!html.includes('id="historyRows"'));
 assert.ok(!html.includes('id="historyStrategyTabs"'));
 assert.ok(!html.includes('class="history-table"'));
 assert.ok(!html.includes('id="paperStatus"'));
 assert.ok(!html.includes('id="shadowStatus"'));
 assert.ok(!html.includes('id="firstRunnerStatus"'));
 for(const x of ['renderFocusPortfolio','focusTradeCard','refreshFocusFeed',
  'focusExpanded','exitDetails','pendingExit','aria-expanded','/api/trades',
  'selectiveFirstAlert'])
  assert.ok(js.includes(x),'Missing progressive trade activity feature '+x);
 assert.ok(!js.includes("renderStrategy('primary'"));
 assert.ok(!js.includes("renderStrategy('momentum'"));
 assert.ok(!js.includes("renderStrategy('firstRunner'"));
 assert.ok(html.includes('data-focus="selectiveFirstAlert"'));
 assert.ok(html.includes('data-focus="selectiveV21"'));
 assert.ok(!html.includes('data-focus="runnerHold"'));
 assert.ok(html.includes('id="paperAccountCash"'));
 for(const id of ['firstAlertAccountCash','firstAlertAccountExposure',
  'firstAlertAccountPnl','firstAlertAccountEquity','firstAlertAccountNote'])
  assert.ok(html.includes('id="'+id+'"'),'Missing separate First Alert account field '+id);
 assert.ok(html.includes('class="funded-accounts"'));
 assert.ok(js.includes('paperAccountFirstAlert'));
 assert.ok(css.includes('.funded-accounts'));
 assert.ok(html.includes('Two independent virtual $1,000 paper accounts'));
 assert.ok(!html.includes('data-focus="earlyCap"'));
 assert.ok(js.includes('SELECTIVE FIRST ALERT'));
 assert.ok(!html.includes('id="earlyCapStatus"'));
 assert.ok(css.includes('.focus-grid'));
 assert.ok(css.includes('.focus-trade-detail'));
 assert.ok(html.includes('NO LIVE ORDERS'));
});
test('entry pipeline and inspector show selective screening evidence',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(html.includes('Original focused signals · three independent paper ledgers'));
 assert.ok(html.includes('id="focusSniper"'));
 assert.ok(js.includes('SELECTIVE ENTRY FILTER EVIDENCE'));
 assert.ok(js.includes('NO SELECTIVE SIGNAL YET'));
 assert.ok(js.includes('SELECTIVE '));
 for(const signal of ['EARLY_ACCUMULATION','MOMENTUM_BREAKOUT',
  'SELL_ABSORPTION','EXIT_ZONE_WATCH','MOMENTUM_WEAKENING'])
  assert.ok(js.includes(signal));
 assert.ok(js.includes('t.firstSignal'));
 assert.ok(js.includes('t.tracking'));
 assert.ok(html.includes('id="selectiveStatus"'));
 assert.ok(html.includes('id="runnerHoldStatus"'));
 assert.ok(html.includes('id="firstAlertStatus"'));
});
test('unverified execution evidence is conspicuously distinguished from realized trading',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(html.includes('Observed FDV ≠ executable price'));
 assert.ok(js.includes('Observed FDV paper proxy only'));
 assert.ok(js.includes('REALIZED'));
 assert.ok(js.includes('NO SELECTIVE SIGNAL YET'));
 assert.ok(js.includes('No positions yet'));
 assert.ok(js.includes("new URLSearchParams({"));
 assert.ok(html.includes('id="focusExport"'));
});
test('backup-first reset remains guarded and credentials preserved',()=>{
 const reset=readFileSync(new URL('../scripts/reset-trading-data.ps1',import.meta.url),'utf8');
 const ignore=readFileSync(new URL('../.gitignore',import.meta.url),'utf8');
 assert.match(reset,/ConfirmReset/);
 assert.match(reset,/Compress-Archive/);
 assert.ok(reset.indexOf('Compress-Archive')<reset.indexOf('Remove-Item -LiteralPath $data'));
 assert.ok(ignore.includes('backups/'));
 assert.ok(ignore.includes('.env'));
});

test('compact phase B dashboard shows live sentiment and ends at the three token columns',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 for(const id of ['marketSentimentPanel','sentimentScore','sentimentConfidence',
  'sentimentRegime','sentimentMomentum','sentimentTransition','sentiment1m',
  'sentiment3m','sentiment5m','sentimentTimeline',
  'sentimentFactorRows','sentimentCoverage','sentimentExplanation'])
  assert.ok(html.includes('id="'+id+'"'),'Missing Phase B monitor '+id);
 assert.ok(js.includes('function renderMarketSentiment()'));
 assert.ok(js.includes('state.marketSentiment'));
 assert.ok(js.includes('m.classificationEligible'));
 assert.ok(js.includes('renderMarketSentiment();'));
 assert.ok(css.includes('.sentiment-panel')&&css.includes('.sentiment-score'));
 for(const id of ['launchList','subscriptionList','entryList'])
  assert.ok(html.includes('id="'+id+'"'));
 assert.ok(!html.includes('class="inspector"'),
  'No permanent inspector below the token columns');
 assert.ok(!html.includes('class="terminal-footer"'),
  'No bottom terminal footer below the token columns');
 assert.ok(!html.includes('<footer>'),
  'No page footer below the token columns');
 assert.ok(html.includes('id="assetDrawer"'));
 assert.ok(html.includes('id="assetDrawerClose"'));
 assert.ok(html.includes('id="assetDrawerBackdrop"'));
 assert.ok(html.includes('id="detail"'),'Inspector detail remains available inside drawer');
 assert.ok(js.includes('function openAssetDrawer(mint)'));
 assert.ok(js.includes('function closeAssetDrawer()'));
 assert.ok(js.includes("if(event.key==='Escape'&&assetDrawerOpen)"));
 assert.ok(js.includes('if(assetDrawerOpen)'));
 assert.ok(!js.includes("$('quotaNote')"));
 assert.ok(css.includes('.asset-drawer[hidden]'));
 assert.ok(css.includes('.asset-drawer-panel'));
 assert.ok(css.includes('.lane-scroll{height:clamp(280px'));
 assert.ok(css.includes('.sentiment-score strong{font-size:22px'));
 assert.doesNotThrow(()=>new Function(js));
});

test('Restored First Alert baseline is visible alongside original Selective 2.0 and 2.1',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(html.includes('id="focusSniper"'));
 assert.ok(html.includes('FIRST ALERT · ORIGINAL FOCUSED SIGNAL'));
 assert.ok(html.includes('Original focused alert · next observed trade entry'));
 assert.ok(html.includes('SELECTIVE 2.0 / 2.1 BAND'));
 assert.ok(html.includes('id="focusBand"'));
 assert.ok(!js.includes('function focusSafeSniper(x)'));
 assert.ok(js.includes('state.focus?.firstAlert'));
 assert.ok(js.includes("firstAlertMode==='BASELINE'"));
 assert.ok(html.includes('01 · ORIGINAL PAPER BASELINE'));
 assert.ok(!html.includes('class="terminal-footer"'));
 assert.ok(!html.includes('<footer>'));
 assert.doesNotThrow(()=>new Function(js));
});

test('Phase C sentiment display loads causal timeline projection and clearly labels older samples',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/app.css',import.meta.url),'utf8');
 assert.ok(html.includes('src="/sentiment-timeline.js"'));
 assert.ok(html.indexOf('src="/sentiment-timeline.js"')<html.indexOf('src="/app.js"'));
 assert.ok(html.includes('id="sentimentTimelineContext"'));
 assert.ok(js.includes('MemeSentimentTimeline.project('));
 assert.ok(js.includes('view.segments'));
 assert.ok(js.includes('PREVIOUS SESSION · HISTORICAL'));
 assert.ok(js.includes('STALE · LAST OBSERVATION'));
 assert.ok(css.includes('#sentimentTimeline{height:48px'));
 assert.doesNotThrow(()=>new Function(js));
});
