// Test-only WebSocket source: never imported by production code.
// Injected through node --import to exercise the real server event loop.
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
class MockProviderSocket{
 constructor(){
  this.readyState=0;this.handlers=new Map();this.sent=[];
  this.created=false;this.streaming=false;
  setTimeout(()=>{this.readyState=1;this.emit('open')},15);
 }
 addEventListener(name,listener){
  if(!this.handlers.has(name))this.handlers.set(name,[]);
  this.handlers.get(name).push(listener);
 }
 emit(name,obj){for(const fn of this.handlers.get(name)||[])fn(obj)}
 message(data){if(this.readyState===1)this.emit('message',{data:JSON.stringify(data)})}
 send(raw){
  let msg;try{msg=JSON.parse(raw)}catch{return}
  this.sent.push(msg);
  if(msg.method==='auth')setTimeout(()=>this.message({type:'auth',status:'ok'}),20);
  if(msg.method==='subscribeNewToken'&&!this.created){
   this.created=true;
   setTimeout(()=>this.message({txType:'create',mint:MINT,name:'Test Momentum',
    symbol:'TSTM',marketCapSol:process.env.TEST_MOCK_FOCUSED==='1'?40:62,solAmount:.2,
    traderPublicKey:'Developer',signature:'LaunchSignature'}),35);
  }
  if(msg.method==='subscribeTokenTrade'&&msg.keys?.includes(MINT)&&!this.streaming){
   this.streaming=true;
   setTimeout(()=>{
    this.message({type:'subscribed',method:'subscribeTokenTrade',keys:[MINT]});
    this.startTrades();
   },20);
  }
 }
 startTrades(){
  const caps=process.env.TEST_MOCK_DIP_FULL==='1'?
   // DR5-DR8 model-only execution fixture. A causally observed reclaim
   // and next-trade entries, +25% flow target, then a trailing exit and
   // protective stops on the other model legs, each on a later trade.
   [100,120,135,150,180,200,185,170,155,145,142,
    143,147,151,155,158,160,165,166,170,205,195,180,160,140]:
   process.env.TEST_MOCK_DIP_ENTRY_RESEARCH==='1'?
   // Distinct observed receipts: impulse, 29% dip, DR3 reclaim,
   // later retest touch, two subsequent independent buys and
   // 5%-12% continuation, then a price return to the prior high.
   [100,120,135,150,180,200,185,170,155,145,142,
    143,147,151,155,158,160,165,166,170,205]:
   process.env.TEST_MOCK_DIP_PULLBACK==='1'?
   // Forward-received 10K to 20K impulse, ~29% dip, subsequent buy
   // recovery and return to prior high, no fabricated earlier labels.
   [100,120,135,150,180,200,185,170,155,145,142,143,147,151,
    155,158,160,178,205]:
   process.env.TEST_MOCK_DIP_RESEARCH==='1'?
   // High-cap research fixture: first observed 12K then genuine
   // covered 15K, 30K, 60K and 100K crossings.
   [120,140,160,250,310,450,590,620,990,1030,980,740,650,540,430]:
   process.env.TEST_MOCK_SNIPER_JUMP==='1'?
   // Sniper qualifies near $4.3K, then next genuine trade jumps to
   // $11K: paper account must NOT fill. Selective 2.1 must still see
   // its genuine $6K–$10K original baseline after the subsequent drop.
   [40,40.5,41,43,110,72,72.3,72.5,72.7,73,73.5,76,75,70,68,63]:
   process.env.TEST_MOCK_FOCUSED==='1'?
   [40,40.5,41,41.5,42,43,44,45,46,48,50,52,50,47,43]:
   [62,62.4,62.8,63.5,64,65.5,66.2,69,72,75,73,69,65.5,60,59];
  const wallets=['WalletA','WalletB','WalletC','WalletD','WalletA','WalletB',
   'WalletC','WalletD','WalletA','WalletB','WalletC','WalletD','WalletB','WalletA','WalletC'];
  caps.forEach((cap,i)=>{
   setTimeout(()=>{
    const e={mint:MINT,txType:
     (process.env.TEST_MOCK_DIP_FULL==='1'||
      process.env.TEST_MOCK_DIP_ENTRY_RESEARCH==='1'||
      process.env.TEST_MOCK_DIP_PULLBACK==='1')&&
     i>=7&&i<=10?'sell':
      process.env.TEST_MOCK_FOCUSED==='1'&&i>=12?'sell':'buy',
      traderPublicKey:wallets[i%wallets.length],
      solAmount:1.15,tokenAmount:1000000-i*1000,
      marketCapSol:cap,signature:'TestSignature'+i,
      quoteMint:'So11111111111111111111111111111111111111112',
      quoteContextResolved:true,isCanonicalPool:true,
      canonicalPool:'TEST_CANONICAL_POOL',poolQuoteReservesUi:20,
      poolBaseReservesUi:1200000};
    if(process.env.TEST_MOCK_SOL_CORROBORATED==='1'){
     // Native-SOL normalized PumpSwap event without an explicit true flag.
     // All corroboration must come from this same received trade.
     e.source='pumpswap';e.pool=e.canonicalPool;e.baseMint=MINT;
     e.quoteTokenDecimals=9;e.quoteLookupDisabled=false;
     e.quoteAmount=e.solAmount;
     delete e.quoteContextResolved;
    }
    if(process.env.TEST_MOCK_QUOTE_CONTEXT_FALSE==='1')
     e.quoteContextResolved=false;
    this.message(e);
    if(i===1)this.message({...e}); // Provider retransmission must NOT count twice.
   },i*240);
  });
  if(process.env.TEST_MOCK_FEED_STALL==='1'){
   // Synthetic launch-only period after trade messages stop.
   ['B','C','D'].forEach((letter,i)=>setTimeout(()=>{
    this.message({txType:'create',mint:letter.repeat(40)+'pump',
     name:'Launch While Trades Stalled',symbol:'STALL',
     marketCapSol:62,signature:'StallLaunch'+i});
   },4400+i*100));
   if(process.env.TEST_MOCK_FEED_RECOVER==='1')setTimeout(()=>{
    this.message({mint:MINT,txType:'buy',traderPublicKey:'RecoveredWallet',
     solAmount:.33,tokenAmount:550000,marketCapSol:67,
     signature:'RecoveredTradeSignature'});
   },6500);
  }
 }
 close(){if(this.readyState===3)return;this.readyState=3;this.emit('close')}
}
globalThis.WebSocket=MockProviderSocket;


// TEST-ONLY read-only Solana JSON-RPC fixture. Production never imports this.
if(process.env.TEST_MOCK_RUG_RPC==='1'){
 const originalFetch=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async(url,options)=>{
  if(!String(url).startsWith('https://mock-rug-rpc.invalid/'))
   return originalFetch(url,options);
  const {method,params}=JSON.parse(options.body);
  if(!['getAccountInfo','getTokenSupply','getTokenLargestAccounts'].includes(method))
   throw Error('Mock RPC refuses non-read-only methods');
  if(params[0]!==MINT)throw Error('Mock RPC mint mismatch');
  calls++;
  let result;
  if(method==='getAccountInfo')result={
   context:{slot:91000},value:{
    owner:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    data:{parsed:{type:'mint',info:{
     decimals:6,
     mintAuthority:'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
     freezeAuthority:null
    }}}
   }
  };
  if(method==='getTokenSupply')result={
   context:{slot:91001},value:{amount:'1000000000'}};
  if(method==='getTokenLargestAccounts')result={
   context:{slot:91001},value:[
    {address:'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',amount:'200000000'},
    {address:'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',amount:'90000000'}
   ]
  };
  return {ok:true,status:200,
   text:async()=>JSON.stringify({jsonrpc:'2.0',id:1,result})};
 };
}
