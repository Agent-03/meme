// MI.1 client: visualization only. No orders, signals, buy/sell prices or keys.
const $=id=>document.getElementById(id);
let latest=null,freeze=false,lastKeys='',activeDay='',lastArchiveRefresh=0;
const number=x=>Number.isFinite(x)?x.toLocaleString():'—';
const fmtBytes=x=>!Number.isFinite(x)?'—':x<1024?x+' B':
 x<1048576?(x/1024).toFixed(1)+' KB':(x/1048576).toFixed(2)+' MB';
const ago=(at,now=Date.now())=>!Number.isFinite(at)?'NO RECEIPTS':
 Math.max(0,Math.round((now-at)/1000))+'S AGO';
const clock=at=>Number.isFinite(at)?
 new Date(at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—';
const txOk=s=>typeof s==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s);
function set(id,value){const el=$(id);if(el&&el.textContent!==String(value))el.textContent=value}
function elem(tag,cl,text){
 const n=document.createElement(tag);if(cl)n.className=cl;
 if(text!==undefined)n.textContent=String(text);return n;
}
function renderChart(data){
 const bins=data.activityMinutes||[];
 const chart=$('activityChart');
 if(!bins.length||!bins.some(x=>x.count>0)){
  $('chartArea').setAttribute('d','');$('chartLine').setAttribute('d','');
  set('chartNote','WAITING FOR RECEIPTS');return;
 }
 const max=Math.max(1,...bins.map(x=>x.count||0));
 const points=bins.map((x,i)=>[
  4+i*(592/Math.max(1,bins.length-1)),
  84-(x.count/max)*70
 ]);
 const line='M '+points.map(x=>x.map(y=>y.toFixed(1)).join(' ')).join(' L ');
 $('chartLine').setAttribute('d',line);
 $('chartArea').setAttribute('d',line+' L 596 87 L 4 87 Z');
 set('chartNote',number(bins.reduce((sum,b)=>sum+b.count,0))+
  ' RECEIPTS / LAST 15 MIN');
 chart.setAttribute('aria-label','Confirmed program log receipts over past 15 minutes, maximum '+max+' per minute');
}
function sourceLabel(program){
 return program==='pumpfun'?'PUMP.FUN':program==='pumpswap'?'PUMPSWAP':'SOURCE EVENT';
}
function renderStream(data){
 if(freeze)return;
 const filter=$('eventFilter').value;
 const rows=(data.recent||[]).filter(x=>filter==='all'||x.program===filter)
  .slice(0,45);
 const keys=rows.map(x=>x.type+'|'+x.program+'|'+x.signature+'|'+x.at).join(';')+'|'+filter;
 if(keys===lastKeys)return;
 const oldKeys=new Set(lastKeys.split(';'));
 const frag=document.createDocumentFragment();
 if(!rows.length){
  frag.append(elem('div','empty','No matching received program logs yet.'));
 }else for(const item of rows){
  const key=item.type+'|'+item.program+'|'+item.signature+'|'+item.at;
  const row=elem('div','event-row');
  if(oldKeys.has(key))row.style.animation='none';
  const info=elem('div','event-info');
  info.append(elem('div','event-icon'+(item.program==='pumpswap'?' swap':''),
   item.program==='pumpswap'?'S':'P'));
  const content=elem('div','event-content');
  const label=elem('div','event-label',sourceLabel(item.program)+' · '+(
    item.type==='transaction_detail'?'RPC TX DETAILS':
    item.type==='program_log'?'PROGRAM LOG':
    item.type.replaceAll('_',' ').toUpperCase()));
  if(item.instructionHints?.length){
   label.append(elem('span','hint',item.instructionHints.slice(0,2).join(' / ')));
  }else if(item.issue){
   label.append(elem('span','hint',item.issue));
  }
  content.append(label);
  if(txOk(item.signature)){
   const link=elem('a','event-signature',item.signature.slice(0,12)+'…'+item.signature.slice(-7));
   link.href='https://solscan.io/tx/'+item.signature;
   link.target='_blank';link.rel='noopener noreferrer';content.append(link);
  }else{
   content.append(elem('span','event-signature',item.note||item.type));
  }
  info.append(content);row.append(info);
  row.append(elem('span','event-slot',item.slot!==null?number(item.slot):'—'));
  row.append(elem('time','event-time',clock(item.at)));
  frag.append(row);
 }
 $('eventStream').replaceChildren(frag);
 lastKeys=keys;
}
function render(data){
 latest=data;
 const active=data.connectionState==='ACTIVE';
 $('connectionLight').className='dot '+(active?'live':
  ['DISCONNECTED','MISSING_HELIUS_API_KEY','CONNECTION_ERROR'].includes(data.connectionState)?'off':'');
 set('connectionText',active?'LIVE PROGRAM FEED':data.connectionState);
 set('lastObserved',data.lastEventAt?'LAST OBSERVATION '+ago(data.lastEventAt):'NO RECEIPTS YET');
 set('observations',number(data.counters?.observations));
 set('uniqueTx',number(data.counters?.uniqueSignatures));
 set('enriched',number(data.counters?.transactionDetails));
 set('sourceBytes',fmtBytes(data.counters?.sourceByteCount));
 set('gaps',number(data.counters?.connectionGaps));
 for(const p of data.programs||[]){
  if(!['pumpfun','pumpswap'].includes(p.name))continue;
  set(p.name+'Count',number(p.observations));
  const state=$(p.name+'State');
  state.textContent=p.subscribed?'SUBSCRIBED · SLOT '+(p.lastSlot??'—'):'NOT SUBSCRIBED';
  state.className=p.subscribed?'ready':'';
 }
 set('wsState',data.connectionState);
 set('feedLag',ago(data.lastEventAt));
 set('sourceMsgs',number(data.counters?.sourceMessages));
 set('reconnects',number(data.counters?.wsReconnects));
 set('stored',number(data.journal?.persisted));
 set('backlog',number(data.journal?.pending));
 set('lost',number(data.journal?.lost));
 const quality=$('dataQuality'),critical=(data.journal?.lost||0)>0||!!data.journal?.lastError;
 const gap=(data.counters?.connectionGaps||0)>0||data.gapOpenSince!==null;
 quality.className='warning-note'+(!critical&&!gap&&active?' healthy':'');
 quality.textContent=critical?'STORAGE INCOMPLETE: lost records or write failures. Audit raw logs before research.':
  !data.configured?'HELIUS_API_KEY is missing. Put it in your local .env file and restart.':
  gap?'Observed source disconnects. Missing transactions are UNKNOWN, not zero activity.':
  !active?'Provider subscriptions are not fully confirmed. No coverage assumptions allowed.':
  'Source connected; journaling continues. This is live observed coverage, not complete historical market data.';
 const q=data.quota||{};
 set('rpcUsed',number(q.rpcCallsToday));
 set('rpcCap','/ '+number(q.rpcDailyCap)+' DAILY RPC CAP');
 set('rpcSample','SAMPLE ~1 / '+number(q.sampledTransactionStride)+' SIGNATURES');
 set('rpcErrors',number(data.counters?.rpcErrors)+' RPC ERRORS');
 set('wssBudget','WSS RECEIVED: '+fmtBytes(data.counters?.sourceByteCount)+
  ' / '+fmtBytes(q.wssReceivedBytesCapPerProcess)+
  (q.wssBudgetPaused?' · CAP REACHED, COLLECTION PAUSED':' · SESSION CAP (RESETS ON RESTART)'));
 $('rpcFill').style.width=(q.rpcDailyCap>0?
  Math.min(100,100*(q.rpcCallsToday/q.rpcDailyCap)):0)+'%';
 renderChart(data);renderStream(data);
}
async function refresh(){
 try{
  const response=await fetch('/api/mi/status',{cache:'no-store'});
  if(!response.ok)throw Error('STATUS_HTTP_'+response.status);
  render(await response.json());
 }catch{
  $('connectionLight').className='dot off';set('connectionText','LOCAL SERVER OFFLINE');
  set('dataQuality','Unable to reach local intelligence server. Data collection status unknown.');
 }
}
async function refreshArchives(){
 try{
  const result=await(await fetch('/api/mi/archives',{cache:'no-store'})).json();
  const days=result.days||[];
  const select=$('archiveDays');
  const previous=select.value;
  const fragment=document.createDocumentFragment();
  fragment.append(elem('option','', 'Choose a date'));
  for(const data of days){
   const option=elem('option','',data.day+' · '+fmtBytes(data.bytes));
   option.value=data.day;fragment.append(option);
  }
  select.replaceChildren(fragment);
  select.value=days.some(x=>x.day===previous)?previous:'';
  $('exportButton').disabled=!select.value;
 }catch{}
}
$('eventFilter').addEventListener('change',()=>{lastKeys='';if(latest)renderStream(latest)});
$('freezeBtn').addEventListener('click',()=>{
 freeze=!freeze;$('freezeBtn').classList.toggle('active',freeze);
 $('freezeBtn').setAttribute('aria-pressed',String(freeze));
 $('freezeBtn').textContent=freeze?'RESUME VIEW':'PAUSE VIEW';
 if(!freeze){lastKeys='';if(latest)renderStream(latest)}
});
$('archiveDays').addEventListener('change',()=>{
 $('exportButton').disabled=!$('archiveDays').value;
});
$('exportButton').addEventListener('click',()=>{
 const day=$('archiveDays').value;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return;
 window.location.href='/api/mi/export?day='+encodeURIComponent(day);
});
void refresh();void refreshArchives();
setInterval(()=>{void refresh()},1800);
setInterval(()=>{void refreshArchives()},30000);
