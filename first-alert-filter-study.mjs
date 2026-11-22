// Forward-only research comparing First Alert filters with its unchanged baseline.
// No wallet, live orders, strategy gating, or retroactive/future observations.
import {stepFirstAlert} from './first-alert.mjs';
import {firstAlertPaperAccount,FIRST_ALERT_FUNDED_MODE} from './first-alert-account.mjs';

export const FIRST_ALERT_STUDY_VARIANTS=Object.freeze([
 'NAME_HISTORY','CHASE_ONLY','COMBINED'
]);
export const DEFAULT_FIRST_ALERT_STUDY_RULES=Object.freeze({
 enabled:true,startingCashUsd:1000,stakeUsd:50,maxChasePct:.05,
 minPreviousNameWins:1,creatorLossVetoMin:2
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const validPrice=x=>finite(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
const safe=x=>typeof x==='string'?x.slice(0,120):'';
const statusOK=new Set(['FILTERED','PENDING_ENTRY','OPEN','CANCELLED','CLOSED','UNRESOLVED']);
const variantOK=x=>FIRST_ALERT_STUDY_VARIANTS.includes(x);

export function normalizeStudyName(value){
 const key=safe(value).normalize('NFKC').toLowerCase()
  .replace(/\s+/g,' ').trim();
 return key.length>=3&&!['unnamed','unknown','n/a','no name'].includes(key)?key:null;
}
export function normalizeStudyCreator(value){
 const id=safe(value).trim();
 return id.length>=3&&!['unknown','—','n/a','none'].includes(id.toLowerCase())?id:null;
}
export function studyEvidence(history,{mint,name,creator,signalAt}){
 const nameKey=normalizeStudyName(name),creatorKey=normalizeStudyCreator(creator);
 const previous=[...history.values()].filter(p=>
  p.mint!==mint&&finite(p.closedAt)&&p.closedAt<signalAt);
 const sameName=nameKey?previous.filter(p=>p.nameKey===nameKey):[];
 const sameCreator=creatorKey?previous.filter(p=>p.creatorKey===creatorKey):[];
 const wins=x=>x.filter(p=>p.realizedProxyPnlUsd>0).length;
 const losses=x=>x.filter(p=>p.realizedProxyPnlUsd<=0).length;
 return {
  name:safe(name)||null,nameKey,creatorKey,
  priorNameClosed:sameName.length,priorNameWins:wins(sameName),
  priorNameLosses:losses(sameName),
  priorCreatorClosed:sameCreator.length,priorCreatorWins:wins(sameCreator),
  priorCreatorLosses:losses(sameCreator),
  // Every count excludes exits at/after the signal. This is NOT
  // current token's eventual outcome or an ex-post ranking.
  evidenceCutoffAt:signalAt,knownAtSignal:true
 };
}
function testGate(variant,evidence,rules){
 const reasons=[];
 if(variant==='NAME_HISTORY'||variant==='COMBINED'){
  if(evidence.priorNameWins<rules.minPreviousNameWins)
   reasons.push('NO_EARLIER_SAME_NAME_WIN');
 }
 if(variant==='COMBINED'&&evidence.creatorKey&&
  evidence.priorCreatorClosed>=rules.creatorLossVetoMin&&
  evidence.priorCreatorWins===0)
  reasons.push('CREATOR_PREVIOUS_LOSSES');
 return reasons;
}
const paperEvent=(position,action,at,fields={})=>({
 type:'first_alert_study_trade',strategy:'FIRST_ALERT_STUDY',
 variant:position.studyVariant,mint:position.mint,at,action,
 status:position.status,alertAt:position.alertAt,
 entryFdvUsd:position.entryFdvUsd??null,
 realizedProxyPnlUsd:position.realizedProxyPnlUsd??0,
 reasons:position.filterReasons||[],paperOnly:true,researchOnly:true,
 ...fields
});
const accountRules=rules=>({
 enabled:true,startingCashUsd:rules.startingCashUsd,stakeUsd:rules.stakeUsd
});
const snapshotRules=(base,rules)=>({
 ...base,enabled:true,stakeUsd:rules.stakeUsd,sniperEnabled:false
});
export class FirstAlertFilterStudy{
 constructor(rules={},startedAt=Date.now()){
  this.rules={...DEFAULT_FIRST_ALERT_STUDY_RULES,...rules};
  if(!finite(this.rules.startingCashUsd)||this.rules.startingCashUsd<50||
   !finite(this.rules.stakeUsd)||this.rules.stakeUsd<=0||
   this.rules.stakeUsd>this.rules.startingCashUsd||
   !finite(this.rules.maxChasePct)||this.rules.maxChasePct<0||
   this.rules.maxChasePct>1||
   !Number.isInteger(this.rules.minPreviousNameWins)||
   this.rules.minPreviousNameWins<1||
   !Number.isInteger(this.rules.creatorLossVetoMin)||
   this.rules.creatorLossVetoMin<1)
   throw Error('Invalid First Alert filter study rules');
  this.startedAt=finite(startedAt)?startedAt:Date.now();
  this.positions=Object.fromEntries(FIRST_ALERT_STUDY_VARIANTS.map(v=>[v,new Map()]));
  this.originalClosed=new Map();
 }
 static restore(saved,rules={}){
  if(!saved||saved.version!==1||!finite(saved.startedAt)||
   !saved.variants||typeof saved.variants!=='object')
   throw Error('Invalid First Alert study checkpoint');
  const study=new FirstAlertFilterStudy(rules,saved.startedAt);
  for(const variant of FIRST_ALERT_STUDY_VARIANTS){
   const rows=saved.variants[variant];
   if(!Array.isArray(rows))throw Error('Missing study variant: '+variant);
   for(const p of rows){
    if(typeof p?.mint!=='string'||!statusOK.has(p.status)||p.studyVariant!==variant)
     throw Error('Invalid '+variant+' study record');
    if(!study.positions[variant].has(p.mint))study.positions[variant].set(p.mint,p);
   }
  }
  if(!Array.isArray(saved.originalClosed))throw Error('Missing original close history');
  for(const rec of saved.originalClosed){
   if(typeof rec?.mint!=='string'||!finite(rec.closedAt)||
    !finite(rec.realizedProxyPnlUsd))throw Error('Invalid original study history');
   study.originalClosed.set(rec.mint,{
    mint:rec.mint,closedAt:rec.closedAt,
    nameKey:normalizeStudyName(rec.nameKey),
    creatorKey:normalizeStudyCreator(rec.creatorKey),
    realizedProxyPnlUsd:rec.realizedProxyPnlUsd
   });
  }
  return study;
 }
 serialize(){
  return {version:1,startedAt:this.startedAt,
   rulesAtCapture:{...this.rules},
   variants:Object.fromEntries(FIRST_ALERT_STUDY_VARIANTS.map(v=>[
    v,[...this.positions[v].values()]
   ])),originalClosed:[...this.originalClosed.values()]};
 }
 // Record ONLY when original First Alert closes after deployment.
 // Historical closed positions from before startup are never imported
 // without time-stamped launch metadata.
 observeOriginalClose(p,{name,creator}={}){
  if(!p||p.status!=='CLOSED'||p.sniperMode||
   !finite(p.closedAt)||p.closedAt<this.startedAt||
   !finite(p.realizedProxyPnlUsd)||
   this.originalClosed.has(p.mint))return false;
  this.originalClosed.set(p.mint,{
   mint:p.mint,closedAt:p.closedAt,
   nameKey:normalizeStudyName(name),
   creatorKey:normalizeStudyCreator(creator),
   realizedProxyPnlUsd:p.realizedProxyPnlUsd
  });
  return true;
 }
 step({x,newAlert=false,firstSignal=null,name=null,creator=null,
  baseRules,maxModeledPoolImpactPct=10}){
  const events=[];
  if(!this.rules.enabled||!baseRules?.enabled)return {changed:false,events};
  let changed=false;
  const signalAt=firstSignal?.at;
  for(const variant of FIRST_ALERT_STUDY_VARIANTS){
   const ledger=this.positions[variant];
   const previous=ledger.get(x.mint)||null;
   if(!previous&&!newAlert)continue;
   let next=previous,variantEvents=[];
   if(!previous){
    if(!finite(signalAt)||!Number.isSafeInteger(x.seq)||x.entryDismissed)continue;
    const evidence=studyEvidence(this.originalClosed,{
     mint:x.mint,name,creator,signalAt
    });
    const reasons=testGate(variant,evidence,this.rules);
    const alertFdvUsd=validPrice(firstSignal.capUsd)?firstSignal.capUsd:null;
    if(reasons.length){
     next={
      mint:x.mint,strategy:'FIRST_ALERT_STUDY',studyVariant:variant,
      status:'FILTERED',alertAt:signalAt,alertSequence:x.seq,alertFdvUsd,
      entryFdvUsd:null,openedAt:null,closedAt:x.now,
      realizedProxyPnlUsd:0,filterReasons:reasons,
      evidenceAtSignal:evidence,stakeUsd:this.rules.stakeUsd,
      reason:reasons.join(' | '),ruleSnapshot:snapshotRules(baseRules,this.rules),
      studyMaxChasePct:this.rules.maxChasePct,
      comparisonOnly:true
     };
     variantEvents.push(paperEvent(next,'FILTERED',x.now,{
      evidenceAtSignal:evidence,reason:next.reason
     }));
    }else{
     const result=stepFirstAlert(null,x,snapshotRules(baseRules,this.rules),{
      newAlert,firstSignal,
      fundingMode:FIRST_ALERT_FUNDED_MODE,
      maxModeledPoolImpactPct
     });
     if(!result.position)continue;
     next=result.position;
     next.strategy='FIRST_ALERT_STUDY';
     next.studyVariant=variant;
     next.evidenceAtSignal=evidence;
     next.filterReasons=[];
     next.studyMaxChasePct=this.rules.maxChasePct;
     variantEvents=result.events.map(e=>paperEvent(next,e.action,e.at,{
      reason:e.reason??null,observedSequence:e.observedSequence??null
     }));
    }
   }else if(statusOK.has(previous.status)&&
    !['FILTERED','CANCELLED','UNRESOLVED'].includes(previous.status)){
    const useChase=variant==='CHASE_ONLY'||variant==='COMBINED';
    const r=previous.ruleSnapshot||snapshotRules(baseRules,this.rules);
    const freshNext=previous.status==='PENDING_ENTRY'&&x.isNewTrade&&
     Number.isSafeInteger(x.seq)&&x.seq>previous.alertSequence&&
     x.tracking===true&&!x.entryDismissed&&validPrice(x.fdvUsd)&&
     finite(x.quoteAt)&&x.now>=x.quoteAt&&
     x.now-x.quoteAt<=r.quoteMaxAgeMs&&
     x.now>=previous.alertAt&&x.now<=previous.alertAt+r.maxEntryWaitMs;
    if(useChase&&freshNext&&validPrice(previous.alertFdvUsd)&&
     x.fdvUsd>previous.alertFdvUsd*(1+previous.studyMaxChasePct)){
     next=structuredClone(previous);
     next.status='CANCELLED';next.closedAt=x.now;
     next.reason='CHASE_ABOVE_5_PERCENT';
     next.filterReasons=['CHASE_ABOVE_5_PERCENT'];
     next.observedChasePct=round(x.fdvUsd/previous.alertFdvUsd-1);
     variantEvents.push(paperEvent(next,'CANCEL',x.now,{
      reason:next.reason,observedFdvUsd:x.fdvUsd,
      observedChasePct:next.observedChasePct,observedSequence:x.seq
     }));
    }else{
     const cash=firstAlertPaperAccount(ledger,accountRules(this.rules));
     const result=stepFirstAlert(previous,x,r,{
      canFund:cash.canEnter,maxModeledPoolImpactPct
     });
     next=result.position;
     if(next)variantEvents=result.events.map(e=>paperEvent(next,e.action,e.at,{
      reason:e.reason??null,observedSequence:e.observedSequence??null,
      observedFdvUsd:e.exit?.observedFdvUsd??null,
      proxyPnlUsd:e.exit?.proxyPnlUsd??null
     }));
    }
   }
   if(next&&(!previous||JSON.stringify(previous)!==JSON.stringify(next))){
    ledger.set(x.mint,next);changed=true;
   }
   events.push(...variantEvents);
  }
  return {changed,events};
 }
 summary(originalPositions=new Map(),limit=12){
  const records=FIRST_ALERT_STUDY_VARIANTS.map(v=>[...this.positions[v].values()]);
  const candidateMints=new Set(records.flatMap(rows=>rows.map(p=>p.mint)));
  const baseline=[...candidateMints].map(mint=>originalPositions.get(mint)).filter(Boolean);
  const closedBaseline=baseline.filter(p=>p.status==='CLOSED');
  const sum=arr=>round(arr.reduce((n,p)=>n+(p.realizedProxyPnlUsd??0),0));
  const baselineSummary={
   signals:candidateMints.size,closed:closedBaseline.length,
   wins:closedBaseline.filter(p=>p.realizedProxyPnlUsd>0).length,
   realizedProxyPnlUsd:sum(closedBaseline),
   winRate:closedBaseline.length?round(closedBaseline.filter(p=>
    p.realizedProxyPnlUsd>0).length/closedBaseline.length*100):null
  };
  const variants={};
  for(let i=0;i<FIRST_ALERT_STUDY_VARIANTS.length;i++){
   const v=FIRST_ALERT_STUDY_VARIANTS[i],all=records[i];
   const filled=all.filter(p=>validPrice(p.entryFdvUsd));
   const closed=all.filter(p=>p.status==='CLOSED');
   const paired=closed.filter(p=>originalPositions.get(p.mint)?.status==='CLOSED');
   const rejected=all.filter(p=>p.status==='FILTERED'||p.status==='CANCELLED'&&
    p.reason==='CHASE_ABOVE_5_PERCENT');
   const missed=rejected.map(p=>originalPositions.get(p.mint)).filter(p=>
    p?.status==='CLOSED'&&p.realizedProxyPnlUsd>0);
   const avoided=rejected.map(p=>originalPositions.get(p.mint)).filter(p=>
    p?.status==='CLOSED'&&p.realizedProxyPnlUsd<0);
   const pnl=sum(closed);
   const ordered=[...closed].sort((a,b)=>a.closedAt-b.closedAt);
   let equity=this.rules.startingCashUsd,peak=equity,maxDrawdown=0;
   for(const p of ordered){
    equity+=p.realizedProxyPnlUsd||0;peak=Math.max(peak,equity);
    maxDrawdown=Math.max(maxDrawdown,peak-equity);
   }
   const winners=closed.filter(p=>p.realizedProxyPnlUsd>0).length;
   const account=firstAlertPaperAccount(this.positions[v],accountRules(this.rules));
   variants[v]={
    signals:all.length,eligible:all.filter(p=>p.status!=='FILTERED').length,
    filtered:all.filter(p=>p.status==='FILTERED').length,
    chaseRejected:all.filter(p=>p.reason==='CHASE_ABOVE_5_PERCENT').length,
    creatorVetoed:all.filter(p=>p.filterReasons?.includes('CREATOR_PREVIOUS_LOSSES')).length,
    pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
    open:all.filter(p=>p.status==='OPEN').length,
    cancelled:all.filter(p=>p.status==='CANCELLED').length,
    unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
    entries:filled.length,closed:closed.length,wins:winners,
    winRate:closed.length?round(winners/closed.length*100):null,
    realizedProxyPnlUsd:pnl,
    realizedOnlyMaxDrawdownUsd:round(maxDrawdown),
    account:{startingCashUsd:this.rules.startingCashUsd,
     stakeUsd:this.rules.stakeUsd,cashUsd:account.availableCashUsd,
     estimatedEquityUsd:account.estimatedEquityUsd},
    pairedClosed:paired.length,pairedStudyPnlUsd:sum(paired),
    pairedBaselinePnlUsd:sum(paired.map(p=>originalPositions.get(p.mint))),
    missedBaselineWinners:missed.length,
    missedBaselineWinnersPnlUsd:sum(missed),
    avoidedBaselineLosers:avoided.length,
    avoidedBaselineLosersPnlUsd:sum(avoided)
   };
  }
  const all=records[2].slice().sort((a,b)=>b.alertAt-a.alertAt);
  const recent=all.slice(0,Math.max(1,Math.min(80,limit))).map(p=>{
   const original=originalPositions.get(p.mint);
   return {mint:p.mint,at:p.alertAt,status:p.status,
    name:p.evidenceAtSignal?.name??null,creator:p.evidenceAtSignal?.creatorKey??null,
    evidence:p.evidenceAtSignal??null,
    reason:p.reason||null,filterReasons:p.filterReasons||[],
    alertFdvUsd:p.alertFdvUsd,entryFdvUsd:p.entryFdvUsd,
    realizedProxyPnlUsd:p.status==='CLOSED'?p.realizedProxyPnlUsd:null,
    baselineStatus:original?.status??null,
    baselinePnlUsd:original?.status==='CLOSED'?original.realizedProxyPnlUsd:null};
  });
  return {enabled:this.rules.enabled,mode:'FORWARD_ONLY_PAPER_RESEARCH',
   startedAt:this.startedAt,observedOriginalClosed:this.originalClosed.size,
   rules:{...this.rules},baseline:baselineSummary,variants,recent,
   note:'Only original First Alert trades closed before each new signal count as historical name/creator evidence. No past journal backfill; unresolved fills and feed gaps remain unverified. P&L and realized-only drawdown are FDV proxies, not live execution. Creator-history veto is experimental.'};
 }
}
