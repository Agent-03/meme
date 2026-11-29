// MI.3C — read only sponsored on-chain Pyth USD accounts.
import {createHash} from 'node:crypto';
export const SOL_ORACLE='7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE';
export const PYTH_RECEIVER='rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
export const SOL_FEED='ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
export const USDC_ORACLE='Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX';
export const USDC_FEED='eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a';
export const QUOTE_ORACLES={
 SOL:{account:SOL_ORACLE,feed:SOL_FEED,decimals:9},
 USDC:{account:USDC_ORACLE,feed:USDC_FEED,decimals:6}
};
// Explicit, operator-approved exact mint/oracle mappings only. Never infer a
// stablecoin from a ticker or price a custom quote from an unverified pool.
export function configureQuoteOracles(raw='[]'){
 const entries=JSON.parse(raw);if(!Array.isArray(entries)||entries.length>12)throw Error('INVALID_NATIVE_QUOTE_CONFIG');
 const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
 for(const e of entries){
  if(!key(e.mint)||['11111111111111111111111111111111','So11111111111111111111111111111111111111112','EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'].includes(e.mint)||!key(e.account)||!/^([0-9a-f]{64})$/i.test(e.feed)||!Number.isInteger(e.decimals)||e.decimals<0||e.decimals>12||Object.hasOwn(QUOTE_ORACLES,e.mint))throw Error('INVALID_NATIVE_QUOTE_CONFIG');
  QUOTE_ORACLES[e.mint]={account:e.account,feed:e.feed.toLowerCase(),decimals:e.decimals,requiresMintVerification:true};
 }
 return Object.fromEntries(Object.entries(QUOTE_ORACLES).map(([symbol,o])=>[symbol,o.account]));
}
const disc=createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0,8);
export const ORACLE_MAX_AGE=120000;
export function decodeQuoteUsd(account,now=Date.now(),symbol='SOL'){
 const config=QUOTE_ORACLES[symbol];if(!config)return null;
 if(account?.owner!==PYTH_RECEIVER||!Array.isArray(account.data)||account.data[1]!=='base64')return null;
 try{
  const b=Buffer.from(account.data[0],'base64');
  // Full verification variant is one byte. Partial verification is rejected.
  if(b.length<133||!b.subarray(0,8).equals(disc)||b[40]!==1||
   b.subarray(41,73).toString('hex')!==config.feed)return null;
  const raw=b.readBigInt64LE(73),conf=b.readBigUInt64LE(81),expo=b.readInt32LE(89);
  const publishedAt=Number(b.readBigInt64LE(93))*1000;
  if(raw<=0n||expo< -18||expo>0||!Number.isSafeInteger(publishedAt)||
   publishedAt>now||now-publishedAt>ORACLE_MAX_AGE)return null;
  const price=Number(raw)*10**expo,confidence=Number(conf)*10**expo;
  if(!Number.isFinite(price)||price<=0||confidence/price>(symbol==='USDC'?0.005:0.02))return null;
  return {source:'PYTH_ONCHAIN_'+symbol+'_USD',symbol,price,confidence,publishedAt,receivedAt:now,account:config.account};
 }catch{return null}
}
export function decodeSolUsd(account,now=Date.now()){return decodeQuoteUsd(account,now,'SOL')}
export function oracleFresh(oracle,now){
 return oracle&&oracle.receivedAt<=now&&oracle.publishedAt<=now&&now-oracle.publishedAt<=ORACLE_MAX_AGE;
}
