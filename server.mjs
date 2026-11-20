import{createServer}from'node:http';import{readFileSync,writeFileSync,mkdirSync}from'node:fs';import{resolve}from'node:path';import{scoreEvidence,marketActivity}from'./signals.mjs';import{loadTokenMetadata,metadataUriAllowed}from'./metadata.mjs';
try{for(const line of readFileSync('.env','utf8').split(/\r?\n/)){const m=line.match(/^([A-Z_]+)=(.*)$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].trim()}}catch{}
const demo=process.argv.includes('--demo'),key=process.env.PUMPDEV_API_KEY||'',port=Number(process.env.PORT||8787),limit=Math.min(20,Math.max(0,Number(process.env.MAX_TRACKED_TOKENS||5))),duration=Number(process.env.TRACK_DURATION_SECONDS||22)*1000,budget=Number(process.env.DAILY_TRADE_MESSAGE_BUDGET||1200);
const items=new Map(),listeners=new Set(),active=new Set();let ws,retry=1000,connected=false,authed=false,launches=0,messageCount=0,notice='',usage={day:new Date().toISOString().slice(0,10),count:0};const usagePath='.data/usage.json';
try{const u=JSON.parse(readFileSync(usagePath,'utf8'));if(u.day===usage.day&&Number.isSafeInteger(u.count))usage=u}catch{}
const today=()=>new Date().toISOString().slice(0,10);
function remaining(){if(usage.day!==today())usage={day:today(),count:0};return Math.max(0,budget-usage.count)}
function count(){remaining();usage.count++;messageCount++;try{mkdirSync('.data',{recursive:true});writeFileSync(usagePath,JSON.stringify(usage))}catch{}}
function emit(){for(const res of listeners)try{res.write('data: {}\n\n')}catch{listeners.delete(res)}}
function safe(s,n=120){return typeof s==='string'?s.slice(0,n):''}
function create(x){if(typeof x.mint!=='string'||x.mint.length<30||items.has(x.mint))return;let item={mint:x.mint,name:safe(x.name)||'Unnamed',symbol:safe(x.symbol)||'—',launched:Date.now(),description:'',image:null,links:{},metadata:'pending',metadataError:null,metadataSource:null,trades:[],evidence:[],cap:Number.isFinite(x.marketCapSol)?x.marketCapSol:null,uri:safe(x.uri,600),tracking:false};items.set(x.mint,item);launches++;while(items.size>220)items.delete(items.keys().next().value);if(item.uri)enqueueMetadata(item);else item.metadata='missing';emit()}
const pendingMetadata=[];let metadataInflight=0;
function enqueueMetadata(t){
 if(!metadataUriAllowed(t.uri)){t.metadata='unsupported';t.metadataError='Unrecognized metadata host or scheme';return}
 if(pendingMetadata.length>=120){const oldest=pendingMetadata.pop();if(oldest){oldest.metadata='skipped';oldest.metadataError='Too many launches; prioritizing newer tokens'}}
 pendingMetadata.unshift(t);t.metadata='queued';drainMetadata();
}
function drainMetadata(){
 while(metadataInflight<8&&pendingMetadata.length){
  const t=pendingMetadata.shift();
  if(!items.has(t.mint))continue;
  metadataInflight++;t.metadata='loading';
  void loadTokenMetadata(t.uri).then(m=>{
   if(!items.has(t.mint))return;
   t.description=m.description;t.image=m.image;t.links=m.links;
   t.metadata='loaded';t.metadataError=null;t.metadataSource=m.metadataSource;
  }).catch(err=>{
   t.metadata='unavailable';t.metadataError=safe(String(err?.message||err),180);
  }).finally(()=>{metadataInflight--;emit();drainMetadata()});
 }
}
function send(method,keys){if(ws?.readyState===1)ws.send(JSON.stringify(keys?{method,keys}:{method}))}
function sync(){if(!authed||!connected)return;const want=new Set(remaining()>0?[...items.values()].filter(x=>Date.now()-x.launched<=duration).slice(-limit).map(x=>x.mint):[]);const del=[...active].filter(x=>!want.has(x)),add=[...want].filter(x=>!active.has(x));if(del.length)send('unsubscribeTokenTrade',del);if(add.length)send('subscribeTokenTrade',add);del.forEach(x=>active.delete(x));add.forEach(x=>active.add(x));for(const t of items.values())t.tracking=active.has(t.mint);if(add.length||del.length)emit()}
function frame(raw){let e;try{e=JSON.parse(typeof raw.data==='string'?raw.data:String(raw.data))}catch{return}if(e.type==='auth'){authed=e.status==='ok';if(!authed)notice='Authentication failed; trade subscriptions disabled';send('subscribeNewToken');sync();emit();return}if(e.type==='error'||e.type==='notice'){notice=safe(e.message||e.code,200);emit();return}if(e.type)return;if(e.txType==='create'){create(e);sync()}else if(e.txType==='buy'||e.txType==='sell'){count();let t=items.get(e.mint);if(t){t.trades.push({side:e.txType,at:Date.now(),wallet:safe(e.traderPublicKey,50)});t.trades=t.trades.filter(x=>Date.now()-x.at<=35000).slice(-130);if(Number.isFinite(e.marketCapSol))t.cap=e.marketCapSol;emit()}if(remaining()===0)sync()}}
function connect(){connected=false;authed=false;ws=new WebSocket('wss://pumpdev.io/ws');ws.addEventListener('open',()=>{connected=true;retry=1000;if(key)ws.send(JSON.stringify({method:'auth',key}));else send('subscribeNewToken');emit()});ws.addEventListener('message',frame);ws.addEventListener('error',()=>{notice='WebSocket transport issue';emit()});ws.addEventListener('close',()=>{connected=false;authed=false;active.clear();setTimeout(connect,retry).unref?.();retry=Math.min(30000,retry*2);emit()})}
if(!demo)connect();else{let i=0;const names=[['Nothing Ever Happens','NEVER'],['Cat In A Suit','CAT'],['Moon Frog','FROG']];function next(){const n=names[i%3],mint=('Demo'+String(i).padStart(4,'0')+'abcdef123456789ABCDEFGHJKLMNPQRSTUVWXYZ').slice(0,44);create({mint,name:n[0],symbol:n[1],marketCapSol:35+i*4});items.get(mint).metadata='demo';items.get(mint).description='Synthetic data, not a real token';i++}next();next();setInterval(next,10000).unref?.()}
setInterval(()=>{sync();emit()},2500).unref?.();
function state(){const now=Date.now();return{mode:demo?'DEMO':'LIVE',connected:demo||connected,authed,notice,launches,subscriptions:active.size,trades:messageCount,quota:{used:usage.count,remaining:remaining(),limit:budget},tokens:[...items.values()].reverse().slice(0,120).map(t=>({mint:t.mint,name:t.name,symbol:t.symbol,launched:t.launched,description:t.description,image:t.image,links:t.links,metadata:t.metadata,metadataError:t.metadataError,metadataSource:t.metadataSource,cap:t.cap,tracking:t.tracking,market:marketActivity(t.trades,now),social:scoreEvidence(t.evidence,now)}))}}
function reply(res,code,obj){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))}
createServer(async(req,res)=>{const u=new URL(req.url,'http://localhost');if(req.method==='GET'&&u.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(readFileSync(new URL('./public/index.html',import.meta.url)))}if(req.method==='GET'&&u.pathname==='/api/state')return reply(res,200,state());if(req.method==='GET'&&u.pathname==='/api/health')return reply(res,200,{ok:true,mode:demo?'demo':'live',connected:demo||connected});if(req.method==='GET'&&u.pathname==='/api/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.write('data: {}\n\n');listeners.add(res);req.on('close',()=>listeners.delete(res));return}if(req.method==='POST'&&u.pathname==='/api/evidence'){let b='';for await(const c of req){b+=c;if(b.length>12000)return reply(res,413,{error:'Too large'})}try{let x=JSON.parse(b),t=items.get(x.mint),e=x.event;if(!t)return reply(res,404,{error:'Unknown mint'});let at=Date.parse(e.observedAt);if(!['x','telegram','other'].includes(e.source)||e.verified!==true||e.independent!==true||!/^https:\/\//.test(e.url)||!Number.isFinite(at)||at>Date.now()||Date.now()-at>3600000)return reply(res,400,{error:'Requires independently verified and recent source'});t.evidence.push({id:safe(e.id,130),source:e.source,verified:true,independent:true,url:safe(e.url,500),observedAt:at,engagement:Number(e.engagement)||0});t.evidence=t.evidence.slice(-80);emit();return reply(res,201,{ok:true})}catch{return reply(res,400,{error:'Invalid JSON'})}}reply(res,404,{error:'Not found'})}).listen(port,'127.0.0.1',()=>console.log('MEME Radar running at http://127.0.0.1:'+port));
