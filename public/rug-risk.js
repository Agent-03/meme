// DR.2: compact read-only rug evidence alongside DR.1 high-cap observations.
// No "safe" badge, no buy/sell controls, no fabricated owner relationships.
(function(root){
 'use strict';
 const doc=root.document;
 const $=id=>doc?.getElementById(id);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const count=x=>finite(x)?x.toLocaleString('en-US'):'—';
 const fixed=x=>finite(x)?x.toFixed(1):'—';
 const money=x=>finite(x)?'$'+x.toLocaleString('en-US',
  {maximumFractionDigits:0}):'—';
 const el=(tag,cls,value)=>{
  const item=doc.createElement(tag);
  if(cls)item.className=cls;
  if(value!==undefined)item.textContent=String(value);
  return item;
 };
 const priority=t=>t.riskStatus==='HIGH_RISK'?'HIGH RISK':
  t.riskStatus==='CAUTION'?'CAUTION':
  t.riskStatus==='NO_CRITICAL_FLAGS_OBSERVED'?'NO CRITICAL FLAGS OBSERVED':
  'INCOMPLETE';
 let cache='';
 function render(data){
  if(!doc||!$('rugRiskPanelTitle')||!data)return;
  const c=data.counts||{};
  for(const [key,val]of Object.entries({
   rugRiskHigh:c.highRisk,rugRiskCaution:c.caution,
   rugRiskUnknown:c.incomplete,rugRiskNoFlags:c.noCriticalFlagsObserved
  })){
   const node=$(key);if(node)node.textContent=count(val);
  }
  const state=$('rugRiskRpcStatus');
  if(state)state.textContent=data.storageWarning?
   'RESEARCH STORAGE ERROR · '+data.storageWarning:
   data.rpc?.invalidUrl?'RPC CONFIGURATION INVALID · no on-chain scans':
   data.rpc?.configured?
    'Solana RPC configured (connection not guaranteed) · '+count(c.scansCompleted)+
    ' scans completed · '+count(c.scansFailed)+' failed':
    'Solana RPC not configured · mint authorities and concentration UNKNOWN; '+
    'observed exact-creator selling and provider pool models can still be researched.';
  const caveat=$('rugRiskCaveat');
  if(caveat)caveat.textContent=
   'RESEARCH ONLY · No risk score proves a rug or guarantees safety. '+
   'Top balances are TOKEN ACCOUNTS (not owners); pools are not excluded. '+
   'Provider-reported reserves are MODEL ONLY, not an executable sell quote. '+
   'All Dip Reclaim entries remain DISABLED.';
  const container=$('rugRiskRecords');
  if(!container)return;
  const rows=Array.isArray(data.records)?data.records.slice(0,10):[];
  const signature=JSON.stringify(rows);
  if(signature===cache)return;
  cache=signature;
  if(!rows.length){
   container.replaceChildren(el('p','rug-risk-empty',
    'No high-cap trade evidence yet. Entries remain disabled.'));
   return;
  }
  container.replaceChildren(...rows.map(t=>{
   const row=el('article','rug-risk-row');
   row.dataset.risk=t.riskStatus||'INCOMPLETE';
   const heading=el('div','rug-risk-name');
   const link=el('a',null,t.mint?.slice(0,12)+'…'||'UNKNOWN MINT');
   link.href='/api/rug-risk?mint='+encodeURIComponent(t.mint||'');
   link.title=t.mint||'';
   heading.append(link,el('small',null,
    t.authority?.tokenProgram||'MINT NOT VERIFIED'));
   const status=el('div','rug-risk-label');
   status.append(el('strong',null,priority(t)));
   const details=el('div','rug-risk-details');
   const authority=t.authority;
   details.append(
    el('span',null,authority?.status==='VERIFIED_MINT_DATA'?
     'Mint: '+(authority.mintAuthority?'ACTIVE':'REVOKED')+
     ' · Freeze: '+(authority.freezeAuthority?'ACTIVE':'REVOKED'):
     'Authorities: UNKNOWN'),
    el('span',null,'Top token-account: '+
     (finite(t.holders?.top1Pct)?fixed(t.holders.top1Pct)+'%':'UNKNOWN')),
    el('span',null,'Creator sells / 60s: '+
     (finite(t.flow?.creatorSellSol)?fixed(t.flow.creatorSellSol)+' SOL':'UNKNOWN')),
    el('span',null,'Reported quote reserve: '+
     (finite(t.liquidity?.reserveQuoteUsd)?money(t.liquidity.reserveQuoteUsd):
      'UNKNOWN')+' · MODEL ONLY')
   );
   const flags=el('div','rug-risk-reasons');
   const warnings=[...(t.riskFlags||[]),...(t.cautions||[])].slice(0,4);
   const unknown=(t.unknowns||[]).filter(x=>x!=='EXECUTABLE_SELL_ROUTE_UNVERIFIED'&&
    x!=='RELATED_WALLET_OWNERSHIP_UNVERIFIED').slice(0,2);
   flags.append(el('small',null,
    warnings.length?warnings.join(' · ').replaceAll('_',' '):
    unknown.length?'MISSING: '+unknown.join(' · ').replaceAll('_',' '):
    'No critical flags in checked fields; ownership and sell route still unverified'));
   row.append(heading,status,details,flags);
   return row;
  }));
 }
 root.MemeRugRisk=Object.freeze({render});
})(typeof window!=='undefined'?window:globalThis);
