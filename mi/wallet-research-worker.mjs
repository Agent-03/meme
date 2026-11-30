// Worker-side exact receipt analysis; never writes the live database.
import {DatabaseSync} from 'node:sqlite';
import {parentPort,workerData} from 'node:worker_threads';
import {accountObservedTrades} from './wallet-accounting.mjs';
import {createFingerprintAccumulator,compareFingerprints} from './wallet-fingerprint.mjs';
import {forwardEvidence} from './wallet-forward-evidence.mjs';
import {researchSummary} from './wallet-discovery.mjs';
const db=new DatabaseSync(workerData.file,{readOnly:true});
db.exec('PRAGMA busy_timeout=3000; PRAGMA query_only=ON');
const MAX=50000,cache=new Map();let cachedRows=0;
const cohortQuery=db.prepare('SELECT selected_at AS selectedAt,cutoff_slot AS cutoffSlot,observations AS selectedObservations FROM wallet_forward_cohort WHERE wallet=?');
const profile=db.prepare('SELECT buys+sells AS n FROM wallet_profiles WHERE wallet=?');
const delta=db.prepare('SELECT rowid AS id,record FROM wallet_receipts WHERE wallet=? AND rowid>? ORDER BY rowid LIMIT ?');
const full=db.prepare('SELECT rowid AS id,record FROM wallet_receipts WHERE wallet=? ORDER BY rowid LIMIT ?');
function evict(){while(cache.size>256||cachedRows>100000){const k=cache.keys().next().value;cachedRows-=cache.get(k).rows.length;cache.delete(k)}}
function analyze(wallet){
 db.exec('BEGIN');
 try{
  const n=profile.get(wallet)?.n??0,cohort=cohortQuery.get(wallet);
  if(n>MAX){db.exec('COMMIT');return {wallet,observations:n,status:'HISTORY_QUERY_LIMIT'}}
  if(!n){db.exec('COMMIT');return null}
  const old=cache.get(wallet);let added=old?delta.all(wallet,old.id,MAX+1):full.all(wallet,MAX+1);
  let rows=old?[...old.rows,...added.map(x=>JSON.parse(x.record))]:added.map(x=>JSON.parse(x.record));
  let incremental=!!old;
  if(rows.length!==n){added=full.all(wallet,MAX+1);rows=added.map(x=>JSON.parse(x.record));incremental=false}
  if(rows.length!==n)throw Error('RECEIPT_COUNT_MISMATCH');
  const id=added.at(-1)?.id??old?.id??0;
  db.exec('COMMIT');
  if(old){cachedRows-=old.rows.length;cache.delete(wallet)}
  const accumulator=incremental?old.accumulator:createFingerprintAccumulator();
  accumulator.append(incremental?rows.slice(old.rows.length):rows);
  cache.set(wallet,{rows,id,accumulator});cachedRows+=rows.length;evict();
  const a=accountObservedTrades(rows),b=accumulator.result(a);
  return {...researchSummary(wallet,rows,b,a),maxObservedSlot:rows.reduce((n,r)=>Math.max(n,r.slot),0),forward:forwardEvidence(rows,cohort),compute:{incrementalRead:incremental,receiptsRead:added.length}};
 }catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
}
// All current eligible profiles enter deterministic sorted neighborhoods.
// Bounded candidate search is approximate, not exhaustive all-pairs.
// Complete-link validation prevents transitive chains from becoming clusters.
function clusters(version){
 const rows=db.prepare("SELECT r.record FROM wallet_research r JOIN wallet_profiles p ON p.wallet=r.wallet WHERE r.version=? AND r.observations=p.buys+p.sells AND r.observations BETWEEN 10 AND 2000 ORDER BY r.wallet").iterate(version);
 const profiles=[];for(const x of rows){const p=JSON.parse(x.record);if(p.behavior)profiles.push(p)}
 const groupOf=new Map(),groups=new Map();let comparisons=0,limited=0;
 const feature=p=>{const b=p.behavior;return [b.fixedSizing.dominantQuote??'',b.fixedSizing.byQuote[0]?.modalQuoteAmount??-1,b.patterns.buyShare??-1,b.frequency.transactionsPerMinute??-1]};
 const cmp=(a,b)=>{comparisons++;return compareFingerprints(a.behavior,b.behavior)};
 const features=new Map(profiles.map(p=>[p.wallet,feature(p)]));
 const order=[...profiles].sort((a,b)=>{const x=features.get(a.wallet),y=features.get(b.wallet);return x[0].localeCompare(y[0])||x[1]-y[1]||x[2]-y[2]||x[3]-y[3]||a.wallet.localeCompare(b.wallet)});
 for(let i=0;i<order.length;i++){
  const p=order[i];let match=null;
  const candidates=new Set();
  for(let j=Math.max(0,i-32);j<i;j++){const g=groupOf.get(order[j].wallet);if(g)candidates.add(g)}
  for(const g of candidates){
   if(g.members.length>=32){limited++;continue}
   let min=1,ok=true;
   for(const q of g.members){const c=cmp(p,q);if(!c||c.similarity<.85){ok=false;break}min=Math.min(min,c.similarity)}
   if(ok){match=g;g.minimumSimilarity=Math.min(g.minimumSimilarity,min);break}
  }
  if(!match){match={members:[],minimumSimilarity:1};groups.set(p.wallet,match)}
  match.members.push(p);groupOf.set(p.wallet,match);
 }
 const coverage=db.prepare("SELECT (SELECT COUNT(DISTINCT json_extract(record,'$.signature')) FROM wallet_receipts) AS observedSignatures,(SELECT COUNT(DISTINCT signature) FROM wallet_reconciliations) AS reconciledSignatures,(SELECT COUNT(*) FROM wallet_reconcile_raw) AS rawTransactions").get();
 return {coverage:{...coverage,fullHistoryVerified:false,netProfitVerified:false},clusters:[...groups.values()].filter(g=>g.members.length>1).map(g=>({members:g.members.map(p=>p.wallet),memberObservations:g.members.map(p=>p.observations),minimumSimilarity:g.minimumSimilarity,threshold:.85,ownershipInferred:false,coordinationVerified:false})),eligibleProfiles:profiles.length,comparisons,limited,method:'ALL_CURRENT_ELIGIBLE_SORTED_NEIGHBORHOODS_COMPLETE_LINK_APPROXIMATE',maxNeighbors:32,maxClusterSize:32};
}
parentPort.on('message',m=>{
 try{
  if(m.type==='cluster')return parentPort.postMessage({id:m.id,cluster:clusters(m.version)});
  const results=[];for(const wallet of m.wallets){try{results.push({wallet,result:analyze(wallet)})}catch(e){results.push({wallet,error:String(e.message).slice(0,120)})}}
  parentPort.postMessage({id:m.id,results});
 }catch(e){parentPort.postMessage({id:m.id,error:String(e.message).slice(0,120)})}
});
