import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTokenMetadata,loadTokenMetadata,metadataUriAllowed} from '../metadata.mjs';

test('extracts token image, description and creator social links',()=>{
 const m=parseTokenMetadata({name:'Doggo',symbol:'DOG',image:'ipfs://bafyfakehash/logo.png',
 description:'Fun meme',twitter:'https://x.com/doggo',website:'https://example.org'});
 assert.equal(m.image,'https://ipfs.io/ipfs/bafyfakehash/logo.png');
 assert.equal(m.description,'Fun meme');
 assert.equal(m.links.x,'https://x.com/doggo');
 assert.equal(m.links.website,'https://example.org/');
});

test('metadata URI must use allowlisted HTTPS gateway',()=>{
 assert.equal(metadataUriAllowed('http://127.0.0.1:8000/a'),false);
 assert.equal(metadataUriAllowed('https://evil.example.com/a'),false);
 assert.equal(metadataUriAllowed('https://ipfs.io/ipfs/token.json'),true);
});

test('rejects unsafe images',()=>{
 const x=parseTokenMetadata({image:'javascript:alert(1)',description:'hi'});
 assert.equal(x.image,null);
});

test('fetches metadata JSON without an API key',async()=>{
 let calls=0;
 const fetcher=async(url,opts)=>{
   calls++;
   assert.equal(opts.redirect,'manual');
   assert.equal(url,'https://ipfs.io/ipfs/bafytest/metadata.json');
   return {ok:true,headers:{get:()=>null},text:async()=>JSON.stringify({
    image:'https://ipfs.io/ipfs/bafytest/image.jpg',description:'test'
   })};
 };
 const m=await loadTokenMetadata('https://ipfs.io/ipfs/bafytest/metadata.json',{fetcher});
 assert.equal(calls,1);
 assert.equal(m.image,'https://ipfs.io/ipfs/bafytest/image.jpg');
 assert.equal(m.description,'test');
});
