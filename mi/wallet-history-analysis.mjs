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
  const rows=db.prepare('SELECT s.signature,s.slot,s.block_time,e.record FROM wallet_history_signatures s LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.wallet=? ORDER BY s.slot,s.signature LIMIT 20001').all(HISTORY_VERSION,wallet);
  db.exec('COMMIT');
  if(rows.length>20000)return {wallet,revision,summary:{target,status:'HISTORY_ANALYSIS_LIMIT',coverageComplete:false,netProfitVerified:false}};
  const records=rows.map(r=>r.record?JSON.parse(r.record):{signature:r.signature,slot:r.slot,blockTime:r.block_time,status:'MISSING_TRANSACTION'});
  const recovered=rows.filter(r=>r.record).length,ledger=reconstructHistory(records);
  const {outcomes,positions,...summary}=ledger;
  const inclusive=reconstructHistory(records,{includeExternalTransfers:true});
  const external=records.filter(r=>r.status==='SWAP_WITH_EXTERNAL_TRANSFERS');
  const refreshed=target.last_refresh_success??0;
  const coverageReady=!!target.head&&!!target.back_done&&!target.refresh_cursor&&target.gaps===0&&recovered===rows.length&&ledger.partialTransactions===0&&records.every(r=>Number.isSafeInteger(r.blockTime));
  const candidate=coverageReady&&!cohort&&now-refreshed<=120000?selectHistoryCohort(records,ledger,now,1):null;
  return {wallet,revision,candidate,summary:{target,coverageComplete:false,historyScope:'WALLET_ADDRESS_ONLY',listedSignatures:rows.length,recoveredRecords:recovered,
   ...summary,positions:positions.slice(0,100),positionsTotal:positions.length,recentOutcomes:outcomes.slice(-30),rawHistoryComplete:false,
   addressWindowEvidenceReady:coverageReady,externalTransferTransactions:external.length,externalTransferLamports:external.reduce((n,r)=>n+BigInt(r.externalNativeTransferLamports),0n).toString(),
   inclusiveCashFlow:{matchedSales:inclusive.matchedSales,matchedCashFlowPnlLamports:inclusive.matchedCashFlowPnlLamports,netProfitVerified:false,note:'Includes explicit external transfers; not independently attributed fees or true net profit.'},historyFingerprint:historyFingerprint(records,ledger),
   validation:evaluateHistoryCohort(records,cohort,{now,coverageReady:coverageReady&&!!cohort&&refreshed>=cohort.deadlineAt})}};
 }catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
}
