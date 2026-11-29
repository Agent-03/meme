import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMintAccount,inspectTopTokenAccounts,normalizeRpcUrl,
 SolanaRugRpcProvider,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID}
 from '../onchain-risk-provider.mjs';

const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const account='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const account2='CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const mintInfo=(fields={},owner=TOKEN_PROGRAM_ID)=>({
 owner,data:{parsed:{type:'mint',info:{
  mintAuthority:null,freezeAuthority:null,decimals:6,...fields
 }}}
});
const supply={context:{slot:1000},value:{amount:'10000000000000000000'}};
const largest={context:{slot:1002},value:[
 {address:account,amount:'3000000000000000000'},
 {address:account2,amount:'2000000000000000000'}
]};
test('reads parsed SPL mint and exposes active mint/freeze authority, never guessing nulls',()=>{
 const verified=inspectMintAccount(mintInfo(),mint,1000);
 assert.equal(verified.status,'VERIFIED_MINT_DATA');
 assert.equal(verified.mintAuthority,null);
 assert.equal(verified.freezeAuthority,null);
 assert.equal(verified.extensionReview,'NOT_APPLICABLE');
 const exposed=inspectMintAccount(mintInfo({
  mintAuthority:account,freezeAuthority:account2
 }),mint,1000);
 assert.deepEqual(exposed.flags,['MINT_AUTHORITY_ACTIVE','FREEZE_AUTHORITY_ACTIVE']);
 const invalid=inspectMintAccount(mintInfo({decimals:null}),mint,1000);
 assert.equal(invalid.status,'UNKNOWN');
 assert.equal(invalid.reason,'MINT_PARSER_UNVERIFIED');
 assert.equal(inspectMintAccount(mintInfo({mintAuthority:123}),mint,1000).status,'UNKNOWN');
 assert.equal(inspectMintAccount(mintInfo({freezeAuthority:false}),mint,1000).status,'UNKNOWN');
 assert.equal(inspectMintAccount({...mintInfo(),owner:'SYSTEM_PROGRAM'},mint,1000).status,'UNKNOWN');
 assert.equal(inspectMintAccount(null,mint,1000).status,'UNKNOWN');
});
test('Token-2022 transfer-hook, permanent delegate and freeze defaults must be exposed',()=>{
 const parsed=mintInfo({extensions:[
  {extension:'permanentDelegate'},
  {extension:'transferHook'},
  {extension:'defaultAccountState'}
 ]},TOKEN_2022_PROGRAM_ID);
 const verified=inspectMintAccount(parsed,mint,1000);
 assert.equal(verified.tokenProgram,'TOKEN_2022');
 assert.equal(verified.extensionReview,'REVIEWED');
 assert.ok(verified.flags.includes('TOKEN_2022_PERMANENTDELEGATE'));
 assert.ok(verified.flags.includes('TOKEN_2022_TRANSFERHOOK'));
 assert.ok(verified.flags.includes('TOKEN_2022_DEFAULTACCOUNTSTATE'));
 const missing=inspectMintAccount(mintInfo({},TOKEN_2022_PROGRAM_ID),mint,1000);
 assert.equal(missing.extensionReview,'UNKNOWN');
 assert.ok(missing.flags.includes('TOKEN_2022_EXTENSIONS_NOT_PARSED'));
 assert.equal(missing.status,'VERIFIED_MINT_DATA');
});
test('unreviewed Token-2022 extensions remain UNKNOWN, never silently cleared',()=>{
 const unreviewed=inspectMintAccount(mintInfo({extensions:[
  {extension:'someNewRestrictionConfig'}
 ]},TOKEN_2022_PROGRAM_ID),mint,1000);
 assert.equal(unreviewed.extensionReview,'UNKNOWN');
 assert.ok(unreviewed.flags.includes('TOKEN_2022_UNREVIEWED_EXTENSION'));
 const transferFee=inspectMintAccount(mintInfo({extensions:[
  {extension:'transferFeeConfig'}
 ]},TOKEN_2022_PROGRAM_ID),mint,1000);
 assert.equal(transferFee.extensionReview,'REVIEWED');
 assert.ok(transferFee.flags.includes('TOKEN_2022_TRANSFERFEECONFIG'));
});
test('largest token ACCOUNT calculation uses exact bigint amounts, never pretends to know wallet owners',()=>{
 const r=inspectTopTokenAccounts({
  supply,largest,supplySlot:1000,largestSlot:1002
 });
 assert.equal(r.status,'ACCOUNT_BALANCES_OBSERVED');
 assert.equal(r.top1Pct,30);
 assert.equal(r.top5Pct,50);
 assert.equal(r.top10Pct,50);
 assert.equal(r.poolAccountsExcluded,false);
 assert.equal(r.beneficialOwnersResolved,false);
 assert.equal(r.returnedAccounts,2);
 assert.equal(r.slot,1000);
 const wrong=inspectTopTokenAccounts({supply,largest:{
  ...largest,value:[{address:account,amount:'11000000000000000000'}]
 },supplySlot:1000,largestSlot:1002});
 assert.equal(wrong.status,'UNKNOWN');
 assert.equal(wrong.reason,'TOKEN_ACCOUNTS_EXCEED_TOTAL_SUPPLY');
});
test('missing, lagged or malformed holder data stays UNKNOWN',()=>{
 const stale=inspectTopTokenAccounts({supply,largest,
  supplySlot:1000,largestSlot:1400});
 assert.equal(stale.reason,'RPC_SNAPSHOTS_NOT_COMPARABLE');
 const empty=inspectTopTokenAccounts({supply,largest:{value:[]},
  supplySlot:1000,largestSlot:1000});
 assert.equal(empty.status,'UNKNOWN');
 const wrong=inspectTopTokenAccounts({supply,largest:{
  value:[{address:account,amount:'oops'}]
 },supplySlot:1000,largestSlot:1000});
 assert.equal(wrong.reason,'UNVERIFIED_TOKEN_ACCOUNT_AMOUNTS');
});
test('RPC endpoint requires HTTPS, never embeds user info or arbitrary methods',async()=>{
 assert.equal(normalizeRpcUrl('http://rpc.example.com'),null);
 assert.equal(normalizeRpcUrl('file:///etc/passwd'),null);
 assert.equal(normalizeRpcUrl('https://alice:secret@rpc.example.com/'),null);
 assert.equal(normalizeRpcUrl('https://rpc.example.com/'),'https://rpc.example.com/');
 const provider=new SolanaRugRpcProvider({rpcUrl:null});
 assert.equal(provider.configured,false);
 await assert.rejects(()=>provider.call('getAccountInfo',[]),/RPC_NOT_CONFIGURED/);
 await assert.rejects(()=>provider.call('sendTransaction',[]),/RPC_NOT_CONFIGURED|UNSUPPORTED/);
});
test('realistic mock RPC scans preserve source slot and distinguish partial failures',async()=>{
 const calls=[];
 const respond=(result)=>({ok:true,text:async()=>JSON.stringify({
  jsonrpc:'2.0',id:1,result})});
 const source=new SolanaRugRpcProvider({
  rpcUrl:'https://rpc.example.com/ignore-api-token',
  fetchImpl:async(url,opts)=>{
   assert.ok(url.startsWith('https://'));
   assert.equal(opts.method,'POST');
   assert.equal(opts.redirect,'error');
   assert.ok(!opts.body.includes('sendTransaction'));
   const r=JSON.parse(opts.body);
   calls.push(r.method);
   if(r.method==='getAccountInfo')
    return respond({context:{slot:1000},value:mintInfo()});
   if(r.method==='getTokenSupply')return respond(supply);
   return respond(largest);
  }
 });
 const output=await source.scanMint(mint,{now:10000});
 assert.deepEqual(calls,['getAccountInfo','getTokenSupply','getTokenLargestAccounts']);
 assert.equal(output.complete,true);
 assert.equal(output.scannedAt,10000);
 assert.equal(output.authority.status,'VERIFIED_MINT_DATA');
 assert.equal(output.holders.top1Pct,30);
 assert.deepEqual(output.partialErrors,[]);
 const partial=new SolanaRugRpcProvider({
  rpcUrl:'https://rpc.example.com/',
  fetchImpl:async(url,opts)=>{
   const r=JSON.parse(opts.body);
   return r.method==='getAccountInfo'?
    respond({context:{slot:1000},value:mintInfo()}):
    ({ok:false,status:429,text:async()=>''});
  }
 });
 const result=await partial.scanMint(mint,{now:10000});
 assert.equal(result.complete,false);
 assert.equal(result.authority.status,'VERIFIED_MINT_DATA');
 assert.equal(result.holders.status,'UNKNOWN');
 assert.ok(result.partialErrors.includes('RPC_HTTP_429'));
});
test('RPC invalid body and errors never return response body or endpoint secrets',async()=>{
 const dangerous='secret-key-in-url';
 const p=new SolanaRugRpcProvider({
  rpcUrl:'https://rpc.example.com/'+dangerous,
  fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({
   jsonrpc:'2.0',error:{code:429,message:'PRIVATE API KEY secret'}})})
 });
 await assert.rejects(()=>p.call('getAccountInfo',[mint]),
  e=>e.message==='RPC_METHOD_ERROR_429'&&!e.message.includes(dangerous));
});
