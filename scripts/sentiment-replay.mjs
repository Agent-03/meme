#!/usr/bin/env node
// Offline research audit. Never writes to .data and never contacts a provider.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {streamMarketObservationJournal} from '../market-observations.mjs';
import {auditSentimentJournal} from '../sentiment-replay-audit.mjs';
import {buildSentimentStrategyReport} from '../sentiment-strategy-study.mjs';

const args=process.argv.slice(2);
const dir=args.find(x=>x.startsWith('--journal='))?.slice('--journal='.length)||
 '.data/journal';
const strict=args.includes('--strict');
const datasets={
 firstAlert:'.data/first-alert-positions.json',
 selectiveFirstAlert:'.data/selective-first-alert-positions.json',
 selectiveV21:'.data/selective-v21-positions.json'
};
const ledgers={};
const readWarnings=[];
for(const [key,file]of Object.entries(datasets)){
 try{
  const parsed=JSON.parse(await readFile(file,'utf8'));
  if(parsed.version!==1||!Array.isArray(parsed.positions))
   throw Error('Unsupported position ledger format');
  ledgers[key]=new Map(parsed.positions.filter(p=>typeof p?.mint==='string')
   .map(p=>[p.mint,p]));
 }catch(error){
  if(error?.code!=='ENOENT')readWarnings.push({
   ledger:key,message:String(error?.message||error).slice(0,130)
  });
  ledgers[key]=new Map();
 }
}
let journalAudit;
try{
 journalAudit=await auditSentimentJournal(streamMarketObservationJournal({
  directory:dir,fromAt:0
 }));
}catch(error){
 console.error('Could not replay journal:',String(error?.message||error));
 process.exitCode=1;
}
if(journalAudit){
 const study=buildSentimentStrategyReport(ledgers);
 const compact=Object.fromEntries(Object.entries(study.strategies)
  .map(([key,s])=>[key,{
   tagged:s.tagged,legacyUntagged:s.legacyUntagged,invalid:s.invalid,
   closed:s.overall.closed,winRatePct:s.overall.winRatePct,
   proxyPnlUsd:s.overall.realizedProxyPnlUsd,
   walkForward:{validationStatus:s.walkForward.validationStatus,
    discoverySignals:s.walkForward.discoverySignals,
    validationSignals:s.walkForward.validationSignals,
    validationClosed:s.walkForward.validationClosed,
    eligibleRegimes:s.walkForward.eligibleRegimes}
  }]));
 console.log(JSON.stringify({
  generatedAt:new Date().toISOString(),
  researchOnly:true,noTradingControls:true,
  journalAudit,
  savedPositionValidation:{totals:study.totals,
   issues:study.auditIssues,strategies:compact},
  readWarnings
 },null,2));
 if(strict&&(!journalAudit.ok||study.totals.invalid>0||readWarnings.length))
  process.exitCode=2;
}
