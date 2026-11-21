// Diagnostic-only trade-feed watchdog; observed data, not a provider quota API.
// A connected WebSocket / successful subscription ACK is NOT proof of trade flow.
const age=(now,t)=>Number.isFinite(t)?Math.max(0,now-t):null;
export const DEFAULT_FEED_RULES=Object.freeze({
 staleMs:45000,minimumLaunches:3
});
export function explicitProviderQuotaNotice(e){
 if(!e||!['error','notice'].includes(e.type))return false;
 const raw=[e.message,e.code,e.status].filter(v=>typeof v==='string'||typeof v==='number').join(' ').toLowerCase();
 // Avoid labelling normal rate limiting or disconnected sockets as quota exhaustion.
 return /quota.{0,50}(exhausted|reached|exceeded|depleted)|quota.{0,30}limit.{0,20}(reached|exceeded|exhausted)|message.?limit.{0,35}(reached|exceeded|exhausted)|credits? exhausted|monthly.{0,20}(exhausted|limit.{0,20}(reached|exceeded))|usage.{0,20}(exceeded|exhausted)|resource_exhausted/.test(raw);
}
export function assessTradeFeed({
 now=Date.now(),demo=false,connected=false,authed=false,confirmed=0,
 lastTradeAt=null,firstConfirmedAt=null,lastLaunchAt=null,launchesSinceTrade=0,
 localRemaining=null,enforceLocalQuota=false,providerQuotaNotice=false,
 staleMs=DEFAULT_FEED_RULES.staleMs,
 minimumLaunches=DEFAULT_FEED_RULES.minimumLaunches
}={}){
 const tradeAgeMs=age(now,lastTradeAt);
 const launchAgeMs=age(now,lastLaunchAt);
 const firstConfirmedAgeMs=age(now,firstConfirmedAt);
 const quotaEstimateReached=Number.isFinite(localRemaining)&&localRemaining<=0;
 const base={lastTradeAt,lastLaunchAt,tradeAgeMs,launchAgeMs,
  firstConfirmedAt,firstConfirmedAgeMs,confirmed,
  launchesSinceTrade,quotaEstimateReached,providerQuotaConfirmed:!!providerQuotaNotice,
  providerQuotaSource:providerQuotaNotice?'explicit_provider_message':null,
  staleThresholdMs:staleMs,minimumLaunches,
  newEntriesPaused:false,discoveryPaused:false,
  note:'Observed transport and local counter only; no provider-side quota lookup or guaranteed trade completeness.'};
 if(demo)return {...base,status:'HEALTHY',reason:'Synthetic demo feed',source:'demo'};
 if(!connected||!authed)return {...base,status:'DISCONNECTED',
  reason:!connected?'Trade WebSocket disconnected':'Trade feed not authenticated',
  source:'transport',newEntriesPaused:true};
 if(providerQuotaNotice)return {...base,status:'QUOTA_LIMITED',source:'provider_notice',
  reason:'Provider explicitly reported a quota or usage limit; no new discovery until actual trade messages resume',
  newEntriesPaused:true,discoveryPaused:true};
 if(enforceLocalQuota&&quotaEstimateReached)return {...base,status:'QUOTA_LIMITED',source:'enforced_local_estimate',
  reason:'Configured local trade-message allowance reached; provider account balance is NOT independently verified',
  newEntriesPaused:true,discoveryPaused:true};
 if(confirmed<=0)return {...base,status:'AWAITING_COVERAGE',source:'subscriptions',
  reason:'No confirmed trade subscriptions; live trade delivery cannot be assessed',
  newEntriesPaused:true};
 // A reconnect restarts the trade-coverage observation window. A trade from
 // the previous socket session must not bypass its new grace period.
 const anchor=Math.max(Number.isFinite(lastTradeAt)?lastTradeAt:0,
  Number.isFinite(firstConfirmedAt)?firstConfirmedAt:0);
 const newSessionHasTrade=Number.isFinite(lastTradeAt)&&
  (!Number.isFinite(firstConfirmedAt)||lastTradeAt>=firstConfirmedAt);
 const evidence=anchor>0&&age(now,anchor)>staleMs&&
  launchesSinceTrade>=minimumLaunches&&Number.isFinite(lastLaunchAt)&&
  lastLaunchAt>anchor;
 if(evidence)return {...base,status:'STALE',source:'observed_launches_without_trades',
  reason:'New launches continue but no trade messages arrived despite confirmed subscriptions; quota exhaustion or provider feed loss is possible, not proven',
  newEntriesPaused:true};
 if(newSessionHasTrade&&tradeAgeMs!==null&&tradeAgeMs<=staleMs)
  return {...base,status:'HEALTHY',source:'received_trades',
   reason:'Recent trade messages received while trade subscriptions are confirmed'};
 if(newSessionHasTrade&&tradeAgeMs!==null)return {...base,status:'QUIET',source:'no_recent_trades',
  reason:'No recent trade messages; too little independent evidence to diagnose an outage or quota exhaustion',
  newEntriesPaused:true};
 return {...base,status:'AWAITING_TRADES',source:'never_received_trades',
  reason:'Trade subscriptions confirmed but no trade observations yet; waiting for corroborating messages',
  newEntriesPaused:true};
}
export function protectQuotaSubscriptions(tokens,activeMints,slots,{focused=false}={}){
 // Enforced or provider-confirmed quota hold: keep only critical *existing*
 // monitored positions and pending-entry confirmations, never discovery tokens.
 // A pending sell intent remains part of an OPEN position.
 const important=t=>t&&(
  ['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus)||
  ['OPEN','PENDING_ENTRY'].includes(t.selectiveFirstAlertStatus)||
  ['PENDING_ENTRY','OPEN'].includes(t.selectiveV21Status)||
  t.runnerHoldStatus==='OPEN'||
  ['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus)||
  (!focused&&(['OPEN','PENDING_ENTRY'].includes(t.paperStatus)||
   ['OPEN','PENDING_ENTRY'].includes(t.firstRunnerStatus)))
 );
 const tokenByMint=new Map(tokens.map(t=>[t.mint,t]));
 const result=[...activeMints].filter(mint=>important(tokenByMint.get(mint)));
 const set=new Set(result);
 const limit=Math.max(0,Math.floor(Number(slots)||0));
 if(set.size<limit)for(const t of tokens){
  if(set.size>=limit)break;
  if(important(t)&&!set.has(t.mint)){set.add(t.mint)}
 }
 return [...set];
}

export function chooseStaleRecoveryProbe(tokens,activeMints,plannedMints,{
 now=Date.now(),lastProbeAt=null,intervalMs=60000,slots=12,focused=false
}={}){
 const current=[...activeMints],limit=Math.max(0,Math.floor(Number(slots)||0));
 if(limit===0||Number.isFinite(lastProbeAt)&&now-lastProbeAt<intervalMs)
  return {mints:current,probeMint:null};
 const byMint=new Map(tokens.map(t=>[t.mint,t]));
 const critical=t=>t&&(
  ['OPEN','PENDING_ENTRY'].includes(t.firstAlertStatus)||
  ['OPEN','PENDING_ENTRY'].includes(t.selectiveFirstAlertStatus)||
  ['PENDING_ENTRY','OPEN'].includes(t.selectiveV21Status)||
  t.runnerHoldStatus==='OPEN'||
  ['OPEN','PENDING_ENTRY'].includes(t.earlyCapStatus)||
  (!focused&&['OPEN','PENDING_ENTRY'].includes(t.paperStatus)));
 const fresh=t=>t&&!Number.isFinite(t.entryPinnedAt)&&
  !t.entryDismissed&&Number.isFinite(t.launched)&&
  t.launched<=now&&now-t.launched<=45000&&
  ['QUEUED','SAMPLING','MONITORING'].includes(t.stage);
 // Prefer a discovery candidate selected by the normal scheduler;
 // fall back to the freshest launch if that candidate is already subscribed.
 const candidates=[...new Set([...plannedMints,
  ...tokens.filter(fresh).sort((a,b)=>b.launched-a.launched).map(t=>t.mint)])];
 const candidate=candidates.find(m=>!current.includes(m)&&fresh(byMint.get(m)));
 if(!candidate)return {mints:current,probeMint:null};
 if(current.length>=limit){
  let replaceAt=current.findIndex(m=>{
   const t=byMint.get(m);
   return t&&!critical(t)&&!Number.isFinite(t.entryPinnedAt);
  });
  // If old idle pinned watchlist tokens occupy every slot, rotate only one
  // noncritical pin rather than permanently blocking all recovery probes.
  if(replaceAt<0)replaceAt=current.findIndex(m=>{
   const t=byMint.get(m);
   return t&&!critical(t);
  });
  if(replaceAt<0)return {mints:current,probeMint:null};
  current.splice(replaceAt,1);
 }
 current.push(candidate);
 return {mints:current,probeMint:candidate};
}
