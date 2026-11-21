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
