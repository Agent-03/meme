import {reconstructHistory,historyFingerprint,HISTORY_VERSION} from './wallet-history-accounting.mjs';
import {selectHistoryCohort,evaluateHistoryCohort} from './wallet-history-validation.mjs';
export function analyzeHistory(db,wallet,now=Date.now()){
 db.exec('BEGIN');
 try{
  const target=db.prepare('SELECT * FROM wallet_history_targets WHERE wallet=?').get(wallet);
  if(!target){db.exec('COMMIT');return null}
  const revision=db.prepare('SELECT revision FROM wallet_history_revision WHERE wallet=?').get(wallet)?.revision??0;
  const cohortRow=db.prepare('SELECT record FROM wallet_history_cohort WHERE wallet=?').get(wallet);
  const cohort=cohortRow?JSON.parse(cohortRow.record):null;
  const query=db.prepare("SELECT s.signature,s.slot,s.block_time,e.record,o.transaction_index FROM wallet_history_signatures s LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? LEFT JOIN wallet_history_order o ON o.signature=s.signature AND o.slot=s.slot WHERE s.wallet=? ORDER BY s.slot,s.signature");
  function* records(){for(const r of query.iterate(HISTORY_VERSION,wallet)){const value=r.record?JSON.parse(r.record):{signature:r.signature,slot:r.slot,blockTime:r.block_time,status:'MISSING_TRANSACTION'};yield {...value,transactionIndex:r.transaction_index??null}}}
  const count=db.prepare("SELECT COUNT(*) AS listed,COUNT(e.signature) AS recovered,MIN(s.slot) AS minSlot,MAX(s.slot) AS maxSlot,MAX(s.block_time) AS lastBlockTime,SUM(CASE WHEN s.block_time IS NULL THEN 1 ELSE 0 END) AS unknownTimes FROM wallet_history_signatures s LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.wallet=?").get(HISTORY_VERSION,wallet);
  // Stream ordered database rows repeatedly. Do not materialize raw transactions
  // or cap the number of address signatures. FIFO lots/outcomes still scale
  // with actual trades and quantiles are exact, not constant-memory.
  const ledger=reconstructHistory(records(),{presorted:true});
  const {outcomes,positions,...summary}=ledger;
  const inclusive=reconstructHistory(records(),{presorted:true,includeExternalTransfers:true});
  let externalCount=0,externalLamports=0n;
  for(const r of records())if(r.status==='SWAP_WITH_EXTERNAL_TRANSFERS'){externalCount++;externalLamports+=BigInt(r.externalNativeTransferLamports)}
  const ranges=db.prepare('SELECT lo,hi,done,kind FROM wallet_history_effective_ranges WHERE wallet=? ORDER BY lo,hi').all(wallet);
  let coveredThrough=-1;for(const r of ranges){if(!r.done||r.lo>coveredThrough+1)break;coveredThrough=Math.max(coveredThrough,r.hi)}
  const ownedWindowReady=count.listed>0&&count.minSlot>=111491819&&count.recovered===count.listed&&coveredThrough>=count.maxSlot&&ranges.every(r=>r.done)&&ledger.partialTransactions===0&&ledger.ambiguousTransactions===0&&!count.unknownTimes;
  const latestObservedAt=Number.isSafeInteger(count.lastBlockTime)?count.lastBlockTime*1000:0;
  const candidate=ownedWindowReady&&!cohort&&latestObservedAt<=now&&now-latestObservedAt<=120000?selectHistoryCohort(records(),ledger,now,1):null;
  const result={wallet,revision,candidate,summary:{target,version:HISTORY_VERSION,coverageComplete:false,historyScope:'WALLET_AND_PROVIDER_INDEXED_OWNED_TOKEN_ACCOUNT_ACTIVITY',listedSignatures:count.listed,recoveredRecords:count.recovered,
   ...summary,positions:positions.slice(0,100),positionsTotal:positions.length,recentOutcomes:outcomes.slice(-30),rawHistoryComplete:false,analysisMode:'SQLITE_STREAMING_SLOT_GROUPS',
   addressWindowEvidenceReady:ownedWindowReady,providerRangeCoverage:{ranges:ranges.length,completed:ranges.filter(r=>r.done).length,coveredThroughSlot:coveredThrough>=0?coveredThrough:null,latestObservedAt:latestObservedAt||null,tokenAccountMetadataBeforeSlot111491819Unsupported:true},
   externalTransferTransactions:externalCount,externalTransferLamports:externalLamports.toString(),
   inclusiveCashFlow:{matchedSales:inclusive.matchedSales,matchedCashFlowPnlLamports:inclusive.matchedCashFlowPnlLamports,netProfitVerified:false,note:'Includes explicit external transfers; not independently attributed fees or true net profit.'},historyFingerprint:historyFingerprint(records(),ledger,{presorted:true}),
   validation:evaluateHistoryCohort(records,cohort,{now,coverageReady:ownedWindowReady&&!!cohort&&latestObservedAt>=cohort.deadlineAt})}};
  db.exec('COMMIT');return result;
 }catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
}
