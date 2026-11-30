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
const hash=createHash('sha256'),counts={},revisions=new Map(),analyses=new Map(),profiles=new Map(),research=new Map(),dirty=new Set(),receiptKeys=new Set();
const issues=[];let issueCount=0,manifest=null,footer=null;
const temp=mkdtempSync(join(tmpdir(),'mi4-replay-')),db=new DatabaseSync(join(temp,'receipts.sqlite'));
process.on('exit',()=>{try{db.close()}catch{}try{rmSync(temp,{recursive:true,force:true})}catch{}});
db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE receipts(event_key TEXT PRIMARY KEY,wallet TEXT NOT NULL,record TEXT NOT NULL); CREATE TABLE raw(signature TEXT PRIMARY KEY,slot INTEGER,record TEXT); CREATE TABLE migration(wallet TEXT,signature TEXT,slot INTEGER,version TEXT,status TEXT,PRIMARY KEY(wallet,signature,version)); CREATE TABLE evidence(wallet TEXT,signature TEXT,version TEXT,record TEXT,PRIMARY KEY(wallet,signature)); CREATE TABLE history(wallet TEXT,signature TEXT,slot INTEGER,block_time INTEGER,PRIMARY KEY(wallet,signature)); CREATE TABLE ord(signature TEXT PRIMARY KEY,slot INTEGER,idx INTEGER,source TEXT,UNIQUE(slot,idx)); CREATE TABLE blocks(slot INTEGER PRIMARY KEY,record TEXT); CREATE TABLE ranges(id INTEGER PRIMARY KEY,wallet TEXT,lo INTEGER,hi INTEGER,done INTEGER,pages INTEGER,transactions INTEGER,kind TEXT,cursor TEXT); CREATE TABLE range_splits(parent_id INTEGER PRIMARY KEY,resume_slot INTEGER,parts INTEGER); CREATE TABLE range_children(parent_id INTEGER,child_id INTEGER PRIMARY KEY); CREATE TABLE range_receipts(range_id INTEGER,signature TEXT,slot INTEGER,idx INTEGER,PRIMARY KEY(range_id,signature)); CREATE TABLE candidates(wallet TEXT,account TEXT,mint TEXT,signature TEXT,slot INTEGER,status TEXT,PRIMARY KEY(wallet,account,mint,signature)); CREATE TABLE ownership_snapshots(wallet TEXT,program TEXT,slot INTEGER,record TEXT,PRIMARY KEY(wallet,program,slot)); BEGIN');
const insert=db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?)');
const putCandidate=db.prepare('INSERT INTO candidates VALUES(?,?,?,?,?,?)'),putOwnerSnapshot=db.prepare('INSERT INTO ownership_snapshots VALUES(?,?,?,?)');
const putMigration=db.prepare('INSERT INTO migration VALUES(?,?,?,?,?)');
const putRaw=db.prepare('INSERT INTO raw VALUES(?,?,?)'),putEvidence=db.prepare('INSERT INTO evidence VALUES(?,?,?,?)'),putHistory=db.prepare('INSERT INTO history VALUES(?,?,?,?)'),putOrder=db.prepare('INSERT INTO ord VALUES(?,?,?,?)'),putBlock=db.prepare('INSERT INTO blocks VALUES(?,?)'),putRange=db.prepare('INSERT INTO ranges VALUES(?,?,?,?,?,?,?,?,?)'),putSplit=db.prepare('INSERT INTO range_splits VALUES(?,?,?)'),putChild=db.prepare('INSERT INTO range_children VALUES(?,?)'),putRangeReceipt=db.prepare('INSERT INTO range_receipts VALUES(?,?,?,?)');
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
 case 'wallet_receipts':if(receiptKeys.has(r.event_key))issue('DUPLICATE_RECEIPT',r.event_key);receiptKeys.add(r.event_key);insert.run(r.event_key,r.wallet,JSON.stringify(r.record));break;
 case 'wallet_profiles':profiles.set(r.wallet,r.buys+r.sells);break;
 case 'wallet_research':research.set(r.wallet,{observations:r.observations,version:r.version,record:r.record});break;
 case 'wallet_research_dirty':dirty.add(r.wallet);break;
 case 'wallet_history_reprocess':putMigration.run(r.wallet,r.signature,r.slot,r.version,r.status);break;
 case 'wallet_history_raw':putRaw.run(r.signature,r.slot,JSON.stringify(r.record));break;
 case 'wallet_history_evidence':putEvidence.run(r.wallet,r.signature,r.version,JSON.stringify(r.record));break;
 case 'wallet_history_signatures':putHistory.run(r.wallet,r.signature,r.slot,r.block_time);break;
 case 'wallet_history_order':putOrder.run(r.signature,r.slot,r.transaction_index,r.source);break;
 case 'wallet_history_block_order':putBlock.run(r.slot,JSON.stringify(r.record));break;
 case 'wallet_history_ranges':putRange.run(r.id,r.wallet,r.lo,r.hi,r.done,r.pages,r.transactions,r.kind,r.cursor);break;
 case 'wallet_history_range_splits':putSplit.run(r.parent_id,r.resume_slot,r.parts);break;
 case 'wallet_history_range_children':putChild.run(r.parent_id,r.child_id);break;
 case 'wallet_history_range_receipts':putRangeReceipt.run(r.range_id,r.signature,r.slot,r.transaction_index);break;
 case 'wallet_history_account_candidates':putCandidate.run(r.wallet,r.account,r.mint,r.signature,r.slot,r.status);break;
 case 'wallet_history_owned_snapshot_receipts':putOwnerSnapshot.run(r.wallet,r.program,r.slot,JSON.stringify(r.record));break;
 case 'wallet_history_revision':revisions.set(r.wallet,r.revision);break;
 case 'wallet_history_analysis':analyses.set(r.wallet,r);break;
 }
}
db.exec('COMMIT; CREATE INDEX receipts_wallet ON receipts(wallet); CREATE INDEX history_wallet_slot ON history(wallet,slot,signature); CREATE INDEX range_receipts_signature ON range_receipts(signature)');
const digest=hash.digest('hex');
if(!manifest||!footer)issue('MANIFEST_OR_FOOTER_MISSING',null);
if(footer?.sha256PreviousLines!==digest)issue('CHECKSUM_MISMATCH',null);
for(const [table,n] of Object.entries(footer?.counts||{}))if((counts[table]||0)!==n)issue('ROW_COUNT_MISMATCH',table);
for(const table of Object.keys(counts))if(!Object.hasOwn(footer?.counts||{},table))issue('UNDECLARED_TABLE',table);
const profileReceipts=[...profiles.values()].reduce((n,x)=>n+x,0);
if(profileReceipts!==receiptKeys.size)issue('PROFILE_RECEIPT_COUNT_MISMATCH',{profileReceipts,receipts:receiptKeys.size});
let currentDirty=0;
const version=manifest?.live?.research?.version||'MI4C-DISC-3';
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
let migrationChecks=0,migrationPending=0,migrationUnresolved=0;
for(const row of db.prepare('SELECT m.*,r.slot AS raw_slot,h.slot AS history_slot,e.version AS evidence_version FROM migration m LEFT JOIN raw r ON r.signature=m.signature LEFT JOIN history h ON h.wallet=m.wallet AND h.signature=m.signature LEFT JOIN evidence e ON e.wallet=m.wallet AND e.signature=m.signature WHERE m.version=?').iterate(HISTORY_VERSION)){
 if(row.raw_slot!==row.slot||row.history_slot!==row.slot||!['PENDING','REPROCESSED','ALREADY_CURRENT','UNRESOLVED_LOCAL_EVIDENCE'].includes(row.status)){issue('MIGRATION_INPUT_OR_STATUS_MISMATCH',row.signature);continue}
 if(['REPROCESSED','ALREADY_CURRENT'].includes(row.status)&&row.evidence_version!==HISTORY_VERSION){issue('MIGRATION_CURRENT_EVIDENCE_MISSING',row.signature);continue}
 migrationChecks++;if(row.status==='PENDING')migrationPending++;if(row.status==='UNRESOLVED_LOCAL_EVIDENCE'&&row.evidence_version!==HISTORY_VERSION)migrationUnresolved++;
}
let reproduced=0,unverifiable=0,currentAnalyses=0,staleAnalyses=0,ledgerChecks=0,orderedChecks=0,rangeChecks=0,rangeSplitChecks=0,matchedSales=0,nonemptyLedgers=0,ownershipChecks=0,ownerSnapshotChecks=0,mediatedCandidates=0,mediatedMatchedSales=0,mediatedReplayed=0;
const getRaw=db.prepare('SELECT slot,record FROM raw WHERE signature=?'),getReceipt=db.prepare('SELECT record FROM receipts WHERE event_key=?'),getBlock=db.prepare('SELECT record FROM blocks WHERE slot=?');
for(const row of db.prepare('SELECT * FROM ord ORDER BY slot,idx').iterate()){
 const raw=getRaw.get(row.signature);
 let ok=false;
 if(row.source==='HELIUS_FINALIZED_FULL_PAGE'){
  const tx=raw?JSON.parse(raw.record):null;
  ok=raw?.slot===row.slot&&tx?.slot===row.slot&&tx?.transaction?.signatures?.[0]===row.signature&&tx?.transactionIndex===row.idx;
 }else if(row.source==='FINALIZED_BLOCK_SIGNATURES'){
  const block=getBlock.get(row.slot);ok=!!block&&JSON.parse(block.record).signatures?.[row.idx]===row.signature;
 }
 if(ok)orderedChecks++;else issue('CANONICAL_ORDER_PROOF_MISSING',row.signature);
}
for(const r of db.prepare('SELECT rr.*,r.wallet,r.lo,r.hi,o.idx AS proven_index,o.slot AS proven_slot,h.signature AS participant FROM range_receipts rr LEFT JOIN ranges r ON r.id=rr.range_id LEFT JOIN ord o ON o.signature=rr.signature LEFT JOIN history h ON h.wallet=r.wallet AND h.signature=rr.signature AND h.slot=rr.slot').iterate()){
 if(!r.participant||r.slot<r.lo||r.slot>r.hi||r.proven_slot!==r.slot||r.proven_index!==r.idx)issue('RANGE_RECEIPT_PROOF_MISMATCH',r.signature);else rangeChecks++;
}
for(const r of db.prepare('SELECT r.id,r.transactions,COUNT(rr.signature) AS n FROM ranges r LEFT JOIN range_receipts rr ON rr.range_id=r.id GROUP BY r.id').iterate())if(r.transactions!==r.n)issue('RANGE_TRANSACTION_COUNT_MISMATCH',r.id);
// Independently verify that a superseded range retains its checkpoint and
// that its children cover every remaining slot exactly once. The boundary
// slot is fetched again, never inferred complete from a partial page.
const children=db.prepare('SELECT c.child_id,r.wallet,r.lo,r.hi,r.kind FROM range_children c LEFT JOIN ranges r ON r.id=c.child_id WHERE c.parent_id=? ORDER BY r.lo,r.hi');
const lastSlot=db.prepare('SELECT MAX(slot) AS last_slot FROM range_receipts WHERE range_id=?');
for(const p of db.prepare('SELECT s.*,r.wallet,r.lo,r.hi,r.done,r.pages,r.kind,r.cursor FROM range_splits s LEFT JOIN ranges r ON r.id=s.parent_id').iterate()){
 const parts=children.all(p.parent_id),last=lastSlot.get(p.parent_id).last_slot;
 let ok=typeof p.wallet==='string'&&p.done===0&&p.parts>=2&&p.parts===parts.length&&p.resume_slot>=p.lo&&p.resume_slot<=p.hi&&
  (p.pages===0?last===null&&p.resume_slot===p.lo:typeof p.cursor==='string'&&last===p.resume_slot);
 let next=p.resume_slot;
 for(const c of parts){if(c.wallet!==p.wallet||c.kind!==p.kind||c.lo!==next||c.hi<c.lo||c.hi>p.hi||c.child_id===p.parent_id)ok=false;next=c.hi+1}
 if(next!==p.hi+1)ok=false;
 if(ok)rangeSplitChecks++;else issue('RANGE_SPLIT_COVERAGE_MISMATCH',p.parent_id);
}
for(const c of db.prepare('SELECT c.child_id FROM range_children c LEFT JOIN range_splits s ON s.parent_id=c.parent_id WHERE s.parent_id IS NULL').iterate())issue('ORPHAN_RANGE_CHILD',c.child_id);
for(const row of db.prepare("SELECT c.*,h.signature AS participant FROM candidates c LEFT JOIN history h ON h.wallet=c.wallet AND h.signature=c.signature AND h.slot=c.slot WHERE c.status IN ('VERIFIED_PARTICIPANT','OTHER_OWNER_AT_TRANSACTION')").iterate()){
 const raw=getRaw.get(row.signature),tx=raw?JSON.parse(raw.record):null,keys=tx?.transaction?.message?.accountKeys?.map(k=>typeof k==='string'?k:k?.pubkey)||[];
 const b=[...(tx?.meta?.preTokenBalances||[]),...(tx?.meta?.postTokenBalances||[])].filter(x=>keys[x.accountIndex]===row.account&&x.mint===row.mint);
 const valid=raw?.slot===row.slot&&(row.status==='VERIFIED_PARTICIPANT'?!!row.participant&&(keys.includes(row.wallet)||b.some(x=>x.owner===row.wallet)):!keys.includes(row.wallet)&&b.length&&b.every(x=>typeof x.owner==='string'&&x.owner!==row.wallet));
 if(valid)ownershipChecks++;else issue('OWNERSHIP_PROOF_MISMATCH',row.signature);
}
for(const row of db.prepare('SELECT * FROM ownership_snapshots').iterate()){
 const snapshot=JSON.parse(row.record),items=snapshot?.value;
 if(snapshot?.context?.slot!==row.slot||!Array.isArray(items)||items.some(x=>x.account?.owner!==row.program||x.account?.data?.parsed?.info?.owner!==row.wallet))issue('OWNER_SNAPSHOT_PROOF_MISMATCH',row.wallet);else ownerSnapshotChecks++;
}
for(const row of db.prepare('SELECT * FROM evidence').iterate()){
 const saved=JSON.parse(row.record),id=row.wallet+':'+row.signature;
 if(row.version!==HISTORY_VERSION||saved.version!==HISTORY_VERSION||!Array.isArray(saved.observedReceiptKeys)){unverifiable++;continue}
 const tx=getRaw.get(saved.signature),observed=saved.observedReceiptKeys.map(k=>getReceipt.get(k));
 if(!tx||tx.slot!==saved.slot||observed.some(x=>!x)){unverifiable++;issue('MISSING_DERIVATION_INPUT',id);continue}
 const replay=deriveHistoryEvidence(JSON.parse(tx.record),{wallet:saved.wallet,signature:saved.signature,slot:saved.slot,observed:observed.map(x=>JSON.parse(x.record))});
 if(!replay){issue('EVIDENCE_REPLAY_REJECTED',id);continue}
 const {observedReceiptKeys,observedReceiptLimitExceeded,...expected}=saved;
 if(!equal(replay,expected))issue('EVIDENCE_REPLAY_DIFFERENCE',id);else{reproduced++;if(replay.mediated?.qualified)mediatedReplayed++;}
}
const streamQuery=db.prepare('SELECT h.signature,h.slot,h.block_time,e.record,o.idx FROM history h LEFT JOIN evidence e ON e.wallet=h.wallet AND e.signature=h.signature AND e.version=? LEFT JOIN ord o ON o.signature=h.signature AND o.slot=h.slot WHERE h.wallet=? ORDER BY h.slot,h.signature');
for(const [wallet,a] of analyses){
 if(revisions.get(wallet)!==a.revision||a.record.version!==HISTORY_VERSION){staleAnalyses++;continue}
 currentAnalyses++;
 function* records(){for(const r of streamQuery.iterate(HISTORY_VERSION,wallet))yield {...(r.record?JSON.parse(r.record):{signature:r.signature,slot:r.slot,blockTime:r.block_time,status:'MISSING_TRANSACTION'}),transactionIndex:r.idx??null}}
 const ledger=reconstructHistory(records(),{presorted:true}),inclusive=reconstructHistory(records(),{presorted:true,includeExternalTransfers:true});
 const fields=['transactions','cashFlowCandidates','matchedSales','unknownSales','matchedCashFlowPnlLamports','matchedAfterAllObservedFailedFeesLamports','networkFeesLamports','failedTransactionFeesLamports','discontinuities','ambiguousTransactions','partialTransactions','unclassifiedDisposals','unknownOpeningBasis','canonicalOrderedTransactions','unknownNetworkFees','explicitExternalTransfersLamports','matchedPurchaseCashLamports','matchedSaleCashLamports','eventFeeFields','mediated'];
 for(const k of fields)if(!equal(ledger[k],a.record[k]))issue('LEDGER_REPLAY_DIFFERENCE',{wallet,field:k});
 if(!equal(historyFingerprint(records(),ledger,{presorted:true}),a.record.historyFingerprint))issue('FINGERPRINT_REPLAY_DIFFERENCE',wallet);
 if(!equal(inclusive.matchedCashFlowPnlLamports,a.record.inclusiveCashFlow?.matchedCashFlowPnlLamports))issue('INCLUSIVE_REPLAY_DIFFERENCE',wallet);
 ledgerChecks++;matchedSales+=ledger.matchedSales;mediatedCandidates+=ledger.mediated.candidates;mediatedMatchedSales+=ledger.mediated.matchedSales;if(ledger.cashFlowCandidates>0)nonemptyLedgers++;
}
const evidenceCount=db.prepare('SELECT COUNT(*) AS n FROM evidence').get().n;
const acceptance={checksumAndReplayPassed:issueCount===0,rawEvidenceNonempty:reproduced>0,canonicalOrderNonempty:orderedChecks>0,rangeEvidenceNonempty:rangeChecks>0,matchedCashFlowNonempty:matchedSales>0,mediatedEvidenceReproduced:mediatedReplayed>0,disc4Status:issueCount?'REPLAY_FAILED':migrationPending?'LOCAL_REPROCESSING_PENDING':migrationUnresolved?'UNRESOLVED_LOCAL_EVIDENCE':mediatedReplayed===0?'NO_MEDIATED_EVIDENCE':mediatedMatchedSales===0?'AWAITING_CURRENT_MATCHED_MEDIATED_LEDGER':'MEDIATED_ACCOUNT_CASH_FLOW_REPRODUCED',mediatedMatchedCashFlowNonempty:mediatedMatchedSales>0,
 status:issueCount?'REPLAY_FAILED':reproduced===0?'NO_CURRENT_HISTORICAL_EVIDENCE':orderedChecks===0?'ORDER_NOT_EXERCISED':matchedSales===0?'NO_MATCHED_CASH_FLOW':'NONEMPTY_REPLAY_PASSED',fullHistoryVerified:false,netProfitVerified:false};
const report={version:'MI4C-DISC3R-REPLAY-2',exportedAt:manifest?.exportedAt??null,gitCommit:manifest?.gitCommit??null,checksum:digest,
 passed:issueCount===0,issueCount,issues,counts,profileReceipts,uniqueReceiptKeys:receiptKeys.size,currentDirty,
 grossResearch:{currentGrossProfiles,grossReplays,excludedGrossProfiles},historicalEvidence:{records:evidenceCount,reproduced,unverifiable,currentAnalyses,staleAnalyses,ledgerChecks,orderedChecks,rangeChecks,rangeSplitChecks,matchedSales,nonemptyLedgers,ownershipChecks,ownerSnapshotChecks,mediatedCandidates,mediatedMatchedSales,mediatedReplayed,migrationChecks,migrationPending,migrationUnresolved},acceptance,
 note:'Reproduces current stored implementation from exported inputs. Does not verify full history, native provider completeness, true net profit, statistical independence or future results.'};
db.close();rmSync(temp,{recursive:true,force:true});
writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({passed:report.passed,issueCount,reproduced,unverifiable,ledgerChecks,acceptance:acceptance.status}));
if(issueCount)process.exitCode=2;
