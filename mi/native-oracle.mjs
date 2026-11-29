// MI.3C — read only the sponsored on-chain Pyth SOL/USD account.
import {createHash} from 'node:crypto';
export const SOL_ORACLE='7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE';
export const PYTH_RECEIVER='rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
export const SOL_FEED='ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const disc=createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0,8);
export const ORACLE_MAX_AGE=120000;
export function decodeSolUsd(account,now=Date.now()){
 if(account?.owner!==PYTH_RECEIVER||!Array.isArray(account.data)||account.data[1]!=='base64')return null;
 try{
  const b=Buffer.from(account.data[0],'base64');
  // Full verification variant is one byte. Partial verification is rejected.
  if(b.length<133||!b.subarray(0,8).equals(disc)||b[40]!==1||
   b.subarray(41,73).toString('hex')!==SOL_FEED)return null;
  const raw=b.readBigInt64LE(73),conf=b.readBigUInt64LE(81),expo=b.readInt32LE(89);
  const publishedAt=Number(b.readBigInt64LE(93))*1000;
  if(raw<=0n||expo< -18||expo>0||!Number.isSafeInteger(publishedAt)||
   publishedAt>now||now-publishedAt>ORACLE_MAX_AGE)return null;
  const price=Number(raw)*10**expo,confidence=Number(conf)*10**expo;
  if(!Number.isFinite(price)||price<=0||confidence/price>0.02)return null;
  return {source:'PYTH_ONCHAIN_SOL_USD',price,confidence,publishedAt,receivedAt:now,account:SOL_ORACLE};
 }catch{return null}
}
export function oracleFresh(oracle,now){
 return oracle&&oracle.receivedAt<=now&&oracle.publishedAt<=now&&now-oracle.publishedAt<=ORACLE_MAX_AGE;
}
