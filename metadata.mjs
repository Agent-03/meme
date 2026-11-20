// Read-only public token metadata resolver. Never fetch arbitrary URLs from user-supplied JSON.
const metadataHosts=new Set([
  'ipfs.io','ipfs.pump.fun','pump.mypinata.cloud','gateway.pinata.cloud',
  'cf-ipfs.com','cloudflare-ipfs.com','ipfs.filebase.io','nftstorage.link',
  'arweave.net','gateway.irys.xyz','pumpdev.io','pump.fun',
  'metadata.pump.fun','ipfs.pumpdev.io'
]);
const clean=(v,max=900)=>typeof v==='string'?v.trim().slice(0,max):'';
const isLocalHost=(h)=>h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||
  h.endsWith('.internal')||h.startsWith('[')||/^[0-9.]+$/.test(h);
const ipfsGateways=['https://ipfs.io/ipfs/','https://pump.mypinata.cloud/ipfs/','https://gateway.pinata.cloud/ipfs/'];
function resolveURL(value,{metadata=false}={}){
  if(typeof value!=='string'||!value.trim()||value.length>1600)return null;
  let s=value.trim();
  if(s.startsWith('ipfs://'))s=ipfsGateways[0]+s.slice(7).replace(/^ipfs\//,'');
  else if(s.startsWith('ar://'))s='https://arweave.net/'+s.slice(5);
  else if(s.startsWith('/ipfs/'))s='https://ipfs.io'+s;
  try{
    const u=new URL(s);
    if(u.protocol!=='https:'||u.port||u.username||u.password||isLocalHost(u.hostname))return null;
    if(metadata&&!metadataHosts.has(u.hostname.toLowerCase()))return null;
    return u.href;
  }catch{return null}
}
function uris(uri){
 const u=resolveURL(uri,{metadata:true});if(!u)return[];
 const a=[u];let parsed=new URL(u);
 const p=parsed.pathname.match(/^\/ipfs\/(.+)$/i);
 if(p)for(const base of ipfsGateways){
  const v=base+p[1]+parsed.search;
  if(!a.includes(v))a.push(v);
 }
 return a.slice(0,4);
}
export function metadataUriAllowed(uri){return uris(uri).length>0}
export function imageUrl(value){return resolveURL(value)}
export function imageProxyAllowed(value){
 const u=resolveURL(value);return !!u&&metadataHosts.has(new URL(u).hostname.toLowerCase());
}
export function parseTokenMetadata(obj){
 if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error('Invalid token metadata JSON');
 const nested=obj.socials&&typeof obj.socials==='object'?obj.socials:{};
 const links={};
 for(const[k,v]of Object.entries({
  x:obj.twitter||obj.x||nested.twitter||nested.x,
  telegram:obj.telegram||nested.telegram,
  website:obj.website||nested.website
 })){
  const url=resolveURL(v);if(url)links[k]=url.slice(0,500);
 }
 return {
  name:clean(obj.name,90),symbol:clean(obj.symbol,35),
  image:resolveURL(obj.image||obj.image_uri||obj.imageUri||obj.imageUrl||obj.image_url||obj.logoURI||obj.logo),
  description:clean(obj.description,1200),
  links
 };
}
async function getJson(initialUrl,{fetcher,timeoutMs,api=false}){
 let url=initialUrl;
 for(let i=0;i<3;i++){
  const ctl=new AbortController();
  const t=setTimeout(()=>ctl.abort(),timeoutMs);t.unref?.();
  let res;
  try{res=await fetcher(url,{redirect:'manual',signal:ctl.signal,headers:{accept:'application/json'}})}
  finally{clearTimeout(t)}
  if([301,302,303,307,308].includes(res.status)){
   const next=res.headers.get('location');const target=next?new URL(next,url).href:null;
   // Official Pump.fun endpoint is fixed; allow its own redirects only onto approved hosts.
   if(!target||(!api&&!resolveURL(target,{metadata:true}))||
     (api&&(!resolveURL(target)||!(['frontend-api-v3.pump.fun','pump.fun'].includes(new URL(target).hostname)))))throw Error('Redirect blocked');
   url=target;continue;
  }
  if(!res.ok)throw Error('HTTP '+res.status);
  const len=Number(res.headers.get('content-length')||0);
  if(len>130000)throw Error('Metadata response too large');
  const raw=await res.text();
  if(raw.length>130000)throw Error('Metadata response too large');
  return JSON.parse(raw);
 }
 throw Error('Too many metadata redirects');
}
const VALID_MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
async function fromOfficial(mint,{fetcher,timeoutMs}){
 if(!VALID_MINT.test(mint||''))throw Error('Invalid mint for official fallback');
 const url='https://frontend-api-v3.pump.fun/coins-v2/'+mint;
 const data=await getJson(url,{fetcher,timeoutMs,api:true});
 return {...parseTokenMetadata(data),metadataSource:'pump.fun coins-v2'};
}
export async function loadTokenMetadata(uri,{mint='',fetcher=fetch,timeoutMs=6000}={}){
 const options={fetcher,timeoutMs};
 let result=null;let err='URI not supported';
 const candidates=uris(uri);
 for(const url of candidates){
  try{
   const data=await getJson(url,options);
   result={...parseTokenMetadata(data),metadataSource:url};
   break;
  }catch(e){err=clean(String(e?.message||e),140)}
 }
 // If metadata lacks an image, or cannot be retrieved, use Pump.fun's coin endpoint
 // as an independent fallback. The endpoint is public and must be requested server-side.
 if((!result||!result.image)&&VALID_MINT.test(mint)){
  try{
   const official=await fromOfficial(mint,options);
   result=result?{
    ...result,
    image:result.image||official.image,
    description:result.description||official.description,
    links:{...official.links,...result.links},
    metadataSource:result.image?result.metadataSource:result.metadataSource+' + pump.fun'
   }:official;
  }catch(e){
   if(!result)err+='; fallback: '+clean(String(e?.message||e),120);
  }
 }
 if(!result)throw Error(err);
 return result;
}
