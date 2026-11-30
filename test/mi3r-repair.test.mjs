import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeNativeEvent,decodeLogEvents,base58Encode} from '../mi/native-decoder.mjs';
import {PROGRAMS} from '../mi/helius-collector.mjs';
import {NativeMarket} from '../mi/native-market.mjs';
import {curveOf,metadataOf,canonicalPool,authorityOf,decodeCurve,decodePool,decodeMint,decodeMetadata} from '../mi/native-identity.mjs';
import {createHash} from 'node:crypto';
// Public on-chain bytes captured in the user's 2026-11-29 audit. No credentials.
const fixtures={
  "sell": "3e2f370aa503dc2a19b00c6b00000000bd00a6210200000016753900000000008005daa3040000000000000000000000a7f897a02eb50000baf742781000000020e73d00000000001400000000000000b21f0000000000000500000000000000ed070000000000006ec73d0000000000f4283d0000000000721215beff033d2aff93d0f362dbaed8b51fb0f608807ae587addb801a3c06ad244e55665e4e7150bbf6a563c7d62cc563dabd8167d656c92a57dd546372223ee4c4ddcdd681e940f190bd1b2bbecd97d09225cc3093807af4e6a563cf05529fa72984415240a73cb9ae57a75dd199b8e8117de924cee6e3e207a40e5909e7aac38e096ec8f61ef5885b38695dd6127c1aecb6e771a3a8bc418c69004435cdbc267b981678f874312ec9b666a65913586c44b588b0abe115f20144d72d80b1019d2c7cfca3d805ec599a107a23059f6ccc012c1b3bcf312f3470a6c06977692e5f000000000000008d96000000000000000000000000000000000000000000008813000000000000f603000000000000f2b1011604000000000000000000000001d1d67349798a030000000000000000000000000000000000640a8a01000000000000000000000000",
  "buy": "67f4521f2cf5777719b00c6b0000000071d9fe62010000009bc1280000000000f3e4f99a000000009bc128000000000064f93dc230b500004c300578100000009bc128000000000014000000000000009f1400000000000005000000000000002805000000000000815a280000000000e245280000000000721215beff033d2aff93d0f362dbaed8b51fb0f608807ae587addb801a3c06adf8d6c1128a874708375b4d487281b69e4ae100036d997d5293da9c822284a8c1791b9c02738c5da38c004c1ef34e85035e0916c765a37f55a076b32956688e6412cb5f4c58ab3089bdcca32e5c9349ead51643ef64ba0c6c18462adfa50715469c1ae1db6bb0b868c64f9fe35cb03fc68311b92970cc8ca2c51f2070dc0604a034c3ccb2b652373b95b29a578a54e7bf761743d83f4f8422d0b43e401c8a6da19d2c7cfca3d805ec599a107a23059f6ccc012c1b3bcf312f3470a6c06977692e5f00000000000000f261000000000000010000000000000000000000000000000000000000000000000000000000000000b33af55501000000120000006275795f65786163745f71756f74655f696e0000000000000000000000000000000088130000000000009402000000000000f2b1011604000000000000000000000001d1d67349798a030000000000000000000000000000000000640a8a01000000000000000000000000"
};
test('audit PumpSwap layouts decode known prefix without inventing tail meaning',()=>{
 for(const [side,hex] of Object.entries(fixtures)){
  const raw=Buffer.from(hex,'hex'),event=decodeNativeEvent('pumpswap',raw);
  assert.ok(event,side);assert.equal(event.name,side==='buy'?'BuyEvent':'SellEvent');
  assert.equal(event.opaqueTailHex,raw.subarray(-8).toString('hex'));
  assert.equal(event.layout,'AUDIT_OBSERVED_OPAQUE_TAIL_8');
  assert.ok(Number(event.fields[side==='buy'?'quote_amount_in':'quote_amount_out'])>0);
  assert.equal(decodeNativeEvent('pumpswap',Buffer.concat([raw,Buffer.from([1])])),null);
  assert.equal(decodeNativeEvent('pumpfun',raw),null);
 }
});
const pk=n=>base58Encode(Buffer.alloc(32,n));
test('raw account recovery requires canonical owner, discriminator, mint and pool',()=>{
 const mint=pk(3),quote='So11111111111111111111111111111111111111112';
 assert.notEqual(curveOf(mint),metadataOf(mint));
 const pool=canonicalPool(mint,quote);
 const account=(owner,b)=>({owner,data:[b.toString('base64'),'base64']});
 const p=Buffer.alloc(211);createHash('sha256').update('account:Pool').digest().copy(p,0,0,8);
 const decode=s=>{let n=0n;for(const c of s)n=n*58n+BigInt('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c));return Buffer.from(n.toString(16).padStart(64,'0'),'hex')};
 decode(authorityOf(mint)).copy(p,11);decode(mint).copy(p,43);decode(quote).copy(p,75);
 assert.equal(decodePool(account(PROGRAMS.pumpswap,p),pool).mint,mint);
 assert.equal(decodePool(account(PROGRAMS.pumpswap,p),pk(9)),null);
 assert.equal(decodePool(account(PROGRAMS.pumpfun,p),pool),null);
 const c=Buffer.alloc(115);createHash('sha256').update('account:BondingCurve').digest().copy(c,0,0,8);
 c.writeBigUInt64LE(1000000000000000n,40);c[48]=1;
 assert.equal(decodeCurve(account(PROGRAMS.pumpfun,c)).complete,true);
 assert.equal(decodeCurve(account(PROGRAMS.pumpswap,c)),null);
 const m=Buffer.alloc(82);m.writeBigUInt64LE(1000000000000000n,36);m[44]=6;m[45]=1;
 assert.equal(decodeMint(account('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',m),mint).decimals,6);
 assert.equal(decodeMint(account(PROGRAMS.pumpfun,m),mint),null);
});
test('known nonmarket events are counted separately',()=>{
 const b=Buffer.from('929fbdac925838f4'+'00'.repeat(72),'hex');
 const decoded=decodeLogEvents(['Program '+PROGRAMS.pumpswap+' invoke [1]','Program data: '+b.toString('base64'),'Program '+PROGRAMS.pumpswap+' success']);
 assert.equal(decoded.ignored,1);assert.equal(decoded.rejected,0);assert.equal(decoded.events.length,0);
});
