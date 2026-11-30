// DISC.4R.1: shared deterministic local decode; never contacts a provider.
import {deriveHistoryEvidence,HISTORY_VERSION} from './wallet-history-accounting.mjs';
export const REPLAY_RAW_SQL='SELECT rowid AS rawRowid,slot,record,fetched_at FROM wallet_history_raw WHERE signature=?';
const where=" FROM wallet_receipts INDEXED BY wallet_receipts_wallet_signature WHERE wallet=? AND json_extract(record,'$.signature')=? ORDER BY event_key LIMIT 1001";
export const REPLAY_OBSERVED_SQL='SELECT event_key,record'+where;
export const REPLAY_KEYS_SQL='SELECT event_key'+where;
export function deriveLocalReplay(task,raw,rows){
 const result={task,stamp:raw?{rawRowid:raw.rawRowid,fetchedAt:raw.fetched_at,slot:raw.slot}:null,observedKeys:rows.map(x=>x.event_key),evidence:null,reason:null};
 if(!raw){result.reason='RAW_NOT_RETAINED';return result}
 if(raw.slot!==task.slot){result.reason='RAW_SLOT_MISMATCH';return result}
 let tx,inputs;
 try{tx=JSON.parse(raw.record)}catch{result.reason='RAW_JSON_INVALID';return result}
 try{inputs=rows.length<=1000?rows.map(x=>{const r=JSON.parse(x.record);if(r?.eventKey!==x.event_key)throw Error('RECEIPT_KEY_MISMATCH');return r}):[]}catch{result.reason='OBSERVED_RECEIPT_INVALID';return result}
 try{
  const evidence=deriveHistoryEvidence(tx,{wallet:task.wallet,signature:task.signature,slot:task.slot,observed:inputs});
  if(!evidence||evidence.version!==HISTORY_VERSION||evidence.wallet!==task.wallet||evidence.signature!==task.signature||evidence.slot!==task.slot){result.reason='DERIVATION_REJECTED';return result}
  evidence.observedReceiptKeys=inputs.map(x=>x.eventKey).sort();evidence.observedReceiptLimitExceeded=rows.length>1000;result.evidence=evidence;
 }catch{result.reason='DERIVATION_FAILED'}
 return result;
}
