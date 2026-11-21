#!/usr/bin/env node
// Read-only end-to-end evidence audit. NEVER alters .data, ledgers or journals.
// Usage: npm.cmd run validate -- [--dir .data] [--json]
import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {buildStrategyLab} from '../strategy-lab.mjs';
import {auditReplayStrategies,JOURNAL_STRATEGIES} from '../replay-audit.mjs';
import {streamJournal} from '../replay.mjs';
const args=process.argv.slice(2);
const option=(flag,fallback)=>{const i=args.indexOf(flag);return i<0?fallback:args[i+1]||fallback};
const directory=resolve(option('--dir','.data'));
const rows={
 primary:'paper-positions.json',shadow:'shadow-positions.json',
 firstAlert:'first-alert-positions.json',
 selectiveFirstAlert:'selective-first-alert-positions.json',
 selectiveV21:'selective-v21-positions.json',runnerHold:'runner-hold-positions.json',
 firstRunner:'first-runner-positions.json',earlyCap:'early-cap-positions.json'
};
const maps={},warnings=[],problems=[];
for(const [key,name]of Object.entries(rows)){
 try{
  const raw=JSON.parse(await readFile(join(directory,name),'utf8'));
  if(raw.version!==1||!Array.isArray(raw.positions))throw Error('unsupported ledger schema');
  const map=new Map();
  for(const p of raw.positions){
   if(typeof p?.mint!=='string'||typeof p?.status!=='string'){
    problems.push(key+': malformed position');continue;
   }
   if(map.has(p.mint))problems.push(key+': duplicate mint '+p.mint.slice(0,8));
   map.set(p.mint,p);
   if(p.status==='CLOSED'&&(!Array.isArray(p.exits)||!p.exits.length))
    warnings.push(key+': closed position with missing exit evidence '+p.mint.slice(0,8));
  }
  maps[key]=map;
 }catch(error){
  maps[key]=new Map();
  // A newly installed experiment has no ledger until its first signal.
  if(['selectiveFirstAlert','selectiveV21'].includes(key)&&error?.code==='ENOENT')continue;
  warnings.push('Unavailable '+name+': '+String(error?.code||error?.message||error));
 }
}
const lab=buildStrategyLab(maps);
const eventsByMint=new Map();
let observedJournalEvents=0,tradeEvents=0;
try{
 for await(const e of streamJournal({directory:join(directory,'journal')})){
  observedJournalEvents++;
  if(e.type==='trade')tradeEvents++;
  if(JOURNAL_STRATEGIES.some(spec=>spec.type===e.type)){
   const arr=eventsByMint.get(e.mint)||[];arr.push(e);eventsByMint.set(e.mint,arr);
  }
 }
}catch(e){problems.push('Journal inspection failed: '+String(e.message||e))}
const issues=[];let unknown=0,passes=0;
for(const [mint,events]of eventsByMint){
 const audit=auditReplayStrategies(events);
 unknown+=audit.unknown;passes+=audit.passed;
 for(const [key,result]of Object.entries(audit.strategies))
  if(result.violations)issues.push({mint,key,findings:result.findings.filter(x=>x.severity==='VIOLATION')});
}
const report={
 tool:'MEME_RADAR_UPDATE_F_READ_ONLY',dataDirectory:directory,
 assessedAt:new Date().toISOString(),source:'independent persisted ledgers + observed journal rows only',
 strategies:lab.rows.map(({key,total,closed,open,pending,unresolved,winRatePct,
  totalClosedProxyPnlUsd,modeledClosed,unverifiedClosed,legacyClosed,matchedPair})=>({
   key,total,closed,open,pending,unresolved,winRatePct,
   totalClosedProxyPnlUsd,modeledClosed,unverifiedClosed,legacyClosed,
   matchedPairs:matchedPair?.closedPairs??null
  })),
 journal:{observedJournalEvents,tradeEvents,strategyMints:eventsByMint.size,
  causalChecksPassed:passes,unknownChecks:unknown,observedViolations:issues.length},
 verdict:issues.length||problems.length?'REQUIRES_REVIEW':
  !observedJournalEvents||warnings.length?'INCOMPLETE':'NO_OBSERVED_VIOLATION',
 problems, warnings:warnings.slice(0,30),warningCount:warnings.length,
 violations:issues.slice(0,30),
 caveat:'Pass is NOT proof of complete trade delivery, actual liquidity, executable fills, or profitable trading. Missing journals/ledgers and legacy sequences reduce coverage. No files changed.'
};
process.stdout.write(JSON.stringify(report,null,2)+'\n');
if(report.verdict==='REQUIRES_REVIEW')process.exitCode=1;
