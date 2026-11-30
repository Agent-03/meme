// Reproduce DISC.3 evidence from raw exported transactions and receipt keys.
// This is a deterministic implementation replay, not independent statistical
// certification or proof that the upstream provider delivered all history.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,createReadStream,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountObservedTrades} from '../mi/wallet-accounting.mjs';
import {fingerprint} from '../mi/wallet-fingerprint.mjs';
import {researchSummary} from '../mi/wallet-discovery.mjs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {deriveHistoryEvidence,reconstructHistory,historyFingerprint,HISTORY_VERSION} from '../mi/wallet-history-accounting.mjs';
const input=process.argv[2],out=process.argv[3];
if(!input||!out)throw Error('Usage: node scripts/verify-mi4-history.mjs <audit.ndjson> <verification.json>');
const stable=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
const equal=(a,b)=>stable(a)===stable(b);
const lines=()=>createInterface({input:createReadStream(input,{encoding:'utf8'}),crlfDelay:Infinity});
const hash=createHash('sha256'),counts={},raw=new Map(),evidence=new Map(),signatures=new Map(),revisions=new Map(),analyses=new Map(),profiles=new Map(),research=new Map(),dirty=new Set(),wanted=new Set(),receiptKeys=new Set();
const issues=[];let issueCount=0,manifest=null,footer=null;
const temp=mkdtempSync(join(tmpdir(),'mi4-replay-')),db=new DatabaseSync(join(temp,'receipts.sqlite'));
process.on('exit',()=>{try{db.close()}catch{}try{rmSync(temp,{recursive:true,force:true})}catch{}});
db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE receipts(wallet TEXT NOT NULL,record TEXT NOT NULL); BEGIN');
const insert=db.prepare('INSERT INTO receipts VALUES(?,?)');
function issue(code,detail){issueCount++;if(issues.length<100)issues.push({code,detail})}
for await(const line of lines()){
 if(!line)continue;
 const x=JSON.parse(line);
 if(footer){issue('AFTER_FOOTER',x.type);continue}
 if(x.type==='footer'){footer=x;continue}
 hash.update(line+'\n');
 if(x.type==='manifest'){if(manifest)issue('DUPLICATE_MANIFEST',null);manifest=x;continue}
 if(x.type!=='row'){issue('UNKNOWN_LINE',x.type);continue}
 const r=x.row;counts[x.table]=(counts[x.table]||0)+1;
 switch(x.table){
 case 'wallet_receipts':if(receiptKeys.has(r.event_key))issue('DUPLICATE_RECEIPT',r.event_key);receiptKeys.add(r.event_key);insert.run(r.wallet,JSON.stringify(r.record));break;
 case 'wallet_profiles':profiles.set(r.wallet,r.buys+r.sells);break;
 case 'wallet_research':research.set(r.wallet,{observations:r.observations,version:r.version,record:r.record});break;
 case 'wallet_research_dirty':dirty.add(r.wallet);break;
 case 'wallet_history_raw':raw.set(r.signature,r);break;
 case 'wallet_history_evidence':{
  evidence.set(r.wallet+':'+r.signature,r.record);
  for(const k of r.record.observedReceiptKeys||[])wanted.add(k);
  break;
 }
 case 'wallet_history_signatures':{const a=signatures.get(r.wallet)||[];a.push(r);signatures.set(r.wallet,a);break}
 case 'wallet_history_revision':revisions.set(r.wallet,r.revision);break;
 case 'wallet_history_analysis':analyses.set(r.wallet,r);break;
 }
}
db.exec('COMMIT; CREATE INDEX receipts_wallet ON receipts(wallet)');
const digest=hash.digest('hex');
if(!manifest||!footer)issue('MANIFEST_OR_FOOTER_MISSING',null);
if(footer?.sha256PreviousLines!==digest)issue('CHECKSUM_MISMATCH',null);
for(const [table,n] of Object.entries(footer?.counts||{}))if((counts[table]||0)!==n)issue('ROW_COUNT_MISMATCH',table);
for(const table of Object.keys(counts))if(!Object.hasOwn(footer?.counts||{},table))issue('UNDECLARED_TABLE',table);
const profileReceipts=[...profiles.values()].reduce((n,x)=>n+x,0);
if(profileReceipts!==receiptKeys.size)issue('PROFILE_RECEIPT_COUNT_MISMATCH',{profileReceipts,receipts:receiptKeys.size});
let currentDirty=0;
const version=manifest?.live?.research?.version;
for(const w of dirty){const r=research.get(w);if(version&&r?.version===version&&r.observations===profiles.get(w))currentDirty++}
if(currentDirty)issue('CURRENT_PROFILE_STILL_DIRTY',currentDirty);
let currentGrossProfiles=0,grossReplays=0,excludedGrossProfiles=0;
const byWallet=db.prepare('SELECT record FROM receipts WHERE wallet=? ORDER BY rowid');
for(const [wallet,p] of research){
 if(p.observations!==profiles.get(wallet)||p.version!=='MI4C-DISC-3')continue;
 currentGrossProfiles++;
 if(p.record.status==='HISTORY_QUERY_LIMIT'){excludedGrossProfiles++;continue}
 const rows=byWallet.all(wallet).map(x=>JSON.parse(x.record));
 if(rows.length!==p.observations||!rows.length){issue('GROSS_PROFILE_RECEIPTS_MISMATCH',wallet);continue}
 const accounting=accountObservedTrades(rows),behavior=fingerprint(rows,accounting),replay=researchSummary(wallet,rows,behavior,accounting);
 // Ignore only the worker/forward checkpoint metadata; compare all actual research features.
 const {compute,forward,maxObservedSlot,...expected}=p.record;
 if(!equal(replay,expected))issue('GROSS_RESEARCH_REPLAY_DIFFERENCE',wallet);else grossReplays++;
}
const observed=new Map();
if(wanted.size)for await(const line of lines()){
 if(!line)continue;const x=JSON.parse(line);
 if(x.type==='row'&&x.table==='wallet_receipts'&&wanted.has(x.row.event_key))observed.set(x.row.event_key,x.row.record);
}
let reproduced=0,unverifiable=0,currentAnalyses=0,staleAnalyses=0,ledgerChecks=0;
for(const [id,saved] of evidence){
 if(saved.version!==HISTORY_VERSION||!Array.isArray(saved.observedReceiptKeys)){unverifiable++;continue}
 const tx=raw.get(saved.signature);
 if(!tx||saved.observedReceiptKeys.some(k=>!observed.has(k))){unverifiable++;issue('MISSING_DERIVATION_INPUT',id);continue}
 const replay=deriveHistoryEvidence(tx.record,{wallet:saved.wallet,signature:saved.signature,slot:saved.slot,observed:saved.observedReceiptKeys.map(k=>observed.get(k))});
 if(!replay){issue('EVIDENCE_REPLAY_REJECTED',id);continue}
 const {observedReceiptKeys,observedReceiptLimitExceeded,...expected}=saved;
 if(!equal(replay,expected))issue('EVIDENCE_REPLAY_DIFFERENCE',id);else reproduced++;
}
for(const [wallet,a] of analyses){
 if(revisions.get(wallet)!==a.revision){staleAnalyses++;continue}
 currentAnalyses++;
 if(a.record.status==='HISTORY_ANALYSIS_LIMIT')continue;
 const list=signatures.get(wallet)||[];
 const rows=list.map(s=>evidence.get(wallet+':'+s.signature)||{signature:s.signature,slot:s.slot,blockTime:s.block_time,status:'MISSING_TRANSACTION'});
 const ledger=reconstructHistory(rows),inclusive=reconstructHistory(rows,{includeExternalTransfers:true});
 const fields=['transactions','cashFlowCandidates','matchedSales','unknownSales','matchedCashFlowPnlLamports','networkFeesLamports','failedTransactionFeesLamports','discontinuities','ambiguousTransactions','partialTransactions','unclassifiedDisposals','unknownOpeningBasis'];
 for(const k of fields)if(!equal(ledger[k],a.record[k]))issue('LEDGER_REPLAY_DIFFERENCE',{wallet,field:k});
 if(!equal(historyFingerprint(rows,ledger),a.record.historyFingerprint))issue('FINGERPRINT_REPLAY_DIFFERENCE',wallet);
 if(!equal(inclusive.matchedCashFlowPnlLamports,a.record.inclusiveCashFlow?.matchedCashFlowPnlLamports))issue('INCLUSIVE_REPLAY_DIFFERENCE',wallet);
 ledgerChecks++;
}
const report={version:'MI4C-DISC3-REPLAY-1',exportedAt:manifest?.exportedAt??null,gitCommit:manifest?.gitCommit??null,checksum:digest,
 passed:issueCount===0,issueCount,issues,counts,profileReceipts,uniqueReceiptKeys:receiptKeys.size,currentDirty,
 grossResearch:{currentGrossProfiles,grossReplays,excludedGrossProfiles},historicalEvidence:{records:evidence.size,reproduced,unverifiable,currentAnalyses,staleAnalyses,ledgerChecks},
 note:'Reproduces current stored implementation from exported inputs. Does not verify full history, native provider completeness, true net profit, statistical independence or future results.'};
db.close();rmSync(temp,{recursive:true,force:true});
writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({passed:report.passed,issueCount,reproduced,unverifiable,ledgerChecks}));
if(issueCount)process.exitCode=2;
