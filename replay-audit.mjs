// Read-only audit of the *recorded* five-strategy event sequence.
// Missing old event metadata is UNKNOWN, not falsely assumed valid or invalid.
export const JOURNAL_STRATEGIES=Object.freeze([
 {key:'primary',type:'paper_trade'},
 {key:'shadow',type:'shadow_trade'},
 {key:'firstAlert',type:'first_alert_trade'},
 {key:'selectiveFirstAlert',type:'selective_first_alert_trade'},
 {key:'selectiveV21',type:'selective_v21_trade'},
 {key:'runnerHold',type:'runner_hold_trade'},
 {key:'firstRunner',type:'first_runner_trade'},
 {key:'earlyCap',type:'early_cap_trade'}
]);
const number=x=>typeof x==='number'&&Number.isFinite(x);
export function auditReplayStrategies(events=[]){
 const results={};let violations=0,unknown=0,verified=0;
 for(const spec of JOURNAL_STRATEGIES){
  const ordered=events.filter(e=>e.type===spec.type)
   .sort((a,b)=>a.at-b.at||(a.seq??0)-(b.seq??0));
  const positions=ordered.filter(e=>e.action==='OPEN');
  const exits=ordered.filter(e=>e.action==='EXIT');
  const intents=ordered.filter(e=>e.action==='EXIT_INTENT');
  const findings=[];
  if(positions.length>1)findings.push({code:'MULTIPLE_ENTRY_OBSERVATIONS',severity:'VIOLATION'});
  if(exits.length&&!positions.length)findings.push({code:'EXIT_WITHOUT_RECORDED_ENTRY',severity:'UNKNOWN'});
  for(const entry of positions){
   // New entries have an observedSequence; legacy paper positions may not.
   const entrySeq=entry.observedSequence??entry.entrySequence;
   const alert=ordered.find(e=>e.action==='ALERT');
   const signalSeq=alert?.alertSequence??alert?.signalSequence??alert?.observedSequence;
   if(number(signalSeq)&&number(entrySeq)){
    if(entrySeq<=signalSeq)findings.push({code:'ENTRY_NOT_AFTER_SIGNAL',severity:'VIOLATION'});
    else findings.push({code:'ENTRY_AFTER_SIGNAL',severity:'PASS'});
   }else findings.push({code:'ENTRY_SIGNAL_SEQUENCE_UNAVAILABLE',severity:'UNKNOWN'});
  }
  for(const e of exits){
   const x=e.exit??{},trigger=x.triggerSequence,fill=x.observedSequence;
   if(number(trigger)&&number(fill)){
    findings.push(trigger<fill?
     {code:'EXIT_AFTER_DISTINCT_TRIGGER_TRADE',severity:'PASS'}:
     {code:'EXIT_NOT_AFTER_TRIGGER',severity:'VIOLATION'});
   }else findings.push({code:'EXIT_SEQUENCE_UNAVAILABLE',severity:'UNKNOWN'});
   if(x.coverageGapAfterTrigger===true)findings.push({
    code:'EXIT_OBSERVATION_GAP',severity:'UNKNOWN'});
   if(x.execution?.status==='UNVERIFIED')findings.push({
    code:'EXIT_EXECUTION_UNVERIFIED',severity:'UNKNOWN'});
  }
  if(intents.length&&!exits.length) findings.push({
   code:'UNFILLED_EXIT_INTENT',severity:'UNKNOWN'});
  const v=findings.filter(f=>f.severity==='VIOLATION').length,
   u=findings.filter(f=>f.severity==='UNKNOWN').length,
   passes=findings.filter(f=>f.severity==='PASS').length;
  violations+=v;unknown+=u;verified+=passes;
  results[spec.key]={entries:positions.length,exitIntents:intents.length,
   recordedExits:exits.length,violations:v,unknown:u,passed:passes,
   verdict:v?'VIOLATION':u?'INCOMPLETE':'NO_OBSERVED_VIOLATION',
   findings};
 }
 return {version:1,verdict:violations?'VIOLATION':unknown?'INCOMPLETE':'NO_OBSERVED_VIOLATION',
  violations,unknown,passed:verified,strategies:results,
  note:'No observed violation never proves complete provider coverage or executable prices. Legacy missing trigger/entry sequences remain UNKNOWN; no historical ticks are invented.'};
}
