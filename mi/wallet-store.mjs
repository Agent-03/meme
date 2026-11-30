// MI.4A — persistent wallet observations. No external wallet services.
// A program's user field is a trading participant, not a proven human owner.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {accountObservedTrades} from './wallet-accounting.mjs';
import {fingerprint,compareFingerprints,FINGERPRINT_VERSION} from './wallet-fingerprint.mjs';
import {researchSummary} from './wallet-discovery.mjs';
const key=s=>typeof s==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const uint=s=>typeof s==='string'&&/^[0-9]{1,20}$/.test(s)&&BigInt(s)<=18446744073709551615n;
const amount=s=>uint(s)&&BigInt(s)>0n;
const MAX_HISTORY=50000;
export class WalletStore{
 constructor({file,now=()=>Date.now()}){
  this.now=now;this.segment=randomUUID();this.connected=false;
  if(file!==':memory:')mkdirSync(dirname(file),{recursive:true});
  this.db=new DatabaseSync(file);
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
  this.db.exec(
   'CREATE TABLE IF NOT EXISTS wallet_receipts(event_key TEXT PRIMARY KEY,wallet TEXT NOT NULL,mint TEXT NOT NULL,segment TEXT NOT NULL,slot INTEGER NOT NULL,chain_at INTEGER NOT NULL,received_at INTEGER NOT NULL,side TEXT NOT NULL,gross_usd REAL,record TEXT NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS wallet_receipts_wallet ON wallet_receipts(wallet,slot,chain_at,received_at);'+
   'CREATE INDEX IF NOT EXISTS wallet_receipts_mint ON wallet_receipts(mint,chain_at);'+
   'CREATE TABLE IF NOT EXISTS wallet_profiles(wallet TEXT PRIMARY KEY,first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL,buys INTEGER NOT NULL,sells INTEGER NOT NULL,priced INTEGER NOT NULL,gross_usd REAL NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS wallet_profiles_recent ON wallet_profiles(last_seen DESC);'+
   'CREATE INDEX IF NOT EXISTS wallet_profiles_volume ON wallet_profiles(gross_usd DESC);'+
   'CREATE TABLE IF NOT EXISTS wallet_segments(segment TEXT PRIMARY KEY,started INTEGER NOT NULL,ended INTEGER,reason TEXT NOT NULL);'+
   "CREATE TRIGGER IF NOT EXISTS wallet_insert_profile AFTER INSERT ON wallet_receipts BEGIN INSERT INTO wallet_profiles VALUES(NEW.wallet,NEW.chain_at,NEW.chain_at,NEW.side='buy',NEW.side='sell',NEW.gross_usd IS NOT NULL,COALESCE(NEW.gross_usd,0)) ON CONFLICT(wallet) DO UPDATE SET first_seen=MIN(first_seen,NEW.chain_at),last_seen=MAX(last_seen,NEW.chain_at),buys=buys+(NEW.side='buy'),sells=sells+(NEW.side='sell'),priced=priced+(NEW.gross_usd IS NOT NULL),gross_usd=gross_usd+COALESCE(NEW.gross_usd,0); END;"
  );
  const q=s=>this.db.prepare(s);
  this.st={
   insert:q('INSERT OR IGNORE INTO wallet_receipts VALUES(?,?,?,?,?,?,?,?,?,?)'),
   profile:q('SELECT * FROM wallet_profiles WHERE wallet=?'),
   rows:q('SELECT record FROM wallet_receipts WHERE wallet=? ORDER BY slot,chain_at,received_at,event_key LIMIT ?'),
   listRecent:q('SELECT * FROM wallet_profiles ORDER BY last_seen DESC,wallet LIMIT ? OFFSET ?'),
   listVolume:q('SELECT * FROM wallet_profiles ORDER BY gross_usd DESC,wallet LIMIT ? OFFSET ?'),
   tokenWallets:q('SELECT wallet,COUNT(*) AS observations,SUM(side=\'buy\') AS buys,SUM(side=\'sell\') AS sells,COUNT(gross_usd) AS priced,SUM(gross_usd) AS grossUsd,MAX(chain_at) AS lastSeen FROM wallet_receipts WHERE mint=? GROUP BY wallet ORDER BY observations DESC,wallet LIMIT ?'),
   similarCandidates:q('SELECT wallet,buys+sells AS observations FROM wallet_profiles WHERE wallet<>? AND buys+sells BETWEEN 10 AND 2000 ORDER BY last_seen DESC,wallet LIMIT 40'),
   count:q('SELECT COUNT(*) AS n FROM wallet_profiles'),
   tradeCount:q('SELECT COUNT(*) AS n FROM wallet_receipts'),
   segmentCount:q('SELECT COUNT(*) AS n FROM wallet_segments'),
   start:q('INSERT INTO wallet_segments VALUES(?,?,NULL,?)'),
   end:q('UPDATE wallet_segments SET ended=?,reason=? WHERE segment=?')
  };
  // Close any uncleanly interrupted capture; end time is unknown, not invented.
  this.db.exec("UPDATE wallet_segments SET reason='UNCLEAN_STOP_END_UNKNOWN' WHERE ended IS NULL AND reason='CONNECTED'");
  this.counters={accepted:0,duplicates:0,rejected:0,writeErrors:0,gaps:0};
 }
 setConnected(yes){
  if(this.connected===yes)return;
  this.connected=false;
  try{
   if(yes){this.segment=randomUUID();this.st.start.run(this.segment,this.now(),'CONNECTED');this.connected=true}
   else{this.st.end.run(this.now(),'DISCONNECTED',this.segment);this.counters.gaps++}
   this.cached=null;
  }catch{this.counters.writeErrors++}
 }
 observe(r){
  if(!this.connected||r.segment!==this.segment||!key(r.wallet)||!key(r.mint)||!key(r.pair)||
   typeof r.eventKey!=='string'||r.eventKey.length>256||r.eventKey.length<1||
   typeof r.signature!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(r.signature)||
   !['buy','sell'].includes(r.side)||!['pumpfun','pumpswap'].includes(r.program)||
   !amount(r.baseRaw)||!amount(r.quoteRaw)||!Number.isSafeInteger(r.slot)||r.slot<0||
   !Number.isSafeInteger(r.chainAt)||!Number.isSafeInteger(r.receivedAt)||r.chainAt>r.receivedAt||r.chainAt<0||
   typeof r.quoteSymbol!=='string'||!(r.grossUsd===null||typeof r.grossUsd==='number'&&Number.isFinite(r.grossUsd)&&r.grossUsd>=0)){
   this.counters.rejected++;return false
  }
  try{
   const result=this.st.insert.run(r.eventKey,r.wallet,r.mint,r.segment,r.slot,r.chainAt,r.receivedAt,r.side,r.grossUsd,JSON.stringify(r));
   if(!result.changes){this.counters.duplicates++;return false}
   this.counters.accepted++;try{this.onReceipt?.(r)}catch{}return true;
  }catch{this.counters.writeErrors++;return false}
 }
 list({sort='recent',limit=50,offset=0}={}){
  const count=Math.max(1,Math.min(100,Number.isInteger(limit)?limit:50));
  const skip=Math.max(0,Math.min(100000,Number.isInteger(offset)?offset:0));
  const rows=(sort==='volume'?this.st.listVolume:this.st.listRecent).all(count,skip);
  return {source:'OBSERVED_NATIVE_PROGRAM_PARTICIPANTS',coverageComplete:false,sort:sort==='volume'?'volume':'recent',offset:skip,limit:count,wallets:rows.map(r=>({
   wallet:r.wallet,firstSeen:r.first_seen,lastSeen:r.last_seen,buys:r.buys,sells:r.sells,pricedObservations:r.priced,
   observedGrossVolumeUsd:r.priced?r.gross_usd:null
  }))};
 }
 profile(wallet,{marks={}}={}){
  if(!key(wallet))return null;
  const p=this.st.profile.get(wallet);if(!p)return null;
  const rows=this.st.rows.all(wallet,MAX_HISTORY+1);
  if(rows.length>MAX_HISTORY)return {wallet,coverageComplete:false,netProfitVerified:false,classification:'HISTORY_QUERY_LIMIT',observations:p.buys+p.sells,
   note:'History exceeds bounded accounting query; no partial-history profitability is displayed.'};
  const receipts=rows.map(x=>JSON.parse(x.record));
  const accounting=accountObservedTrades(receipts,{marks});
  const behavior=fingerprint(receipts,accounting);
  // Holding-time samples are internal; publish their aggregates only.
  const {matchedHoldingSeconds,matchedOutcomes,...summary}=accounting;
  const {behavior:_,...research}=researchSummary(wallet,receipts,behavior,accounting);
  return {wallet,firstSeen:p.first_seen,lastSeen:p.last_seen,observations:receipts.length,
   ...summary,behavior,research,positions:accounting.positions.slice(0,100),positionsTotal:accounting.positions.length,
   recentReceipts:receipts.slice(-20).reverse()};
 }
 similar(wallet){
  if(!key(wallet))return null;
  const p=this.st.profile.get(wallet);if(!p)return null;
  const base={wallet,version:FINGERPRINT_VERSION,coverageComplete:false,ownershipInferred:false,
   method:'RECENT_40_ELIGIBLE_WALLETS_DESCRIPTIVE_COMPARISON',minimumObservations:10,maximumCandidateObservations:2000,
   note:'Candidate-limited research comparison, not a complete search, ownership link, coordination verdict or trading recommendation.'};
  if(p.buys+p.sells<10||p.buys+p.sells>2000)return {...base,status:'TARGET_OUTSIDE_SAMPLE_BOUNDS',candidatesExamined:0,matches:[]};
  const rows=this.st.rows.all(wallet,2001).map(x=>JSON.parse(x.record));
  const a=fingerprint(rows,accountObservedTrades(rows)),mints=new Set(rows.map(x=>x.mint)),matches=[];
  const candidates=this.st.similarCandidates.all(wallet);
  for(const c of candidates){
   const rs=this.st.rows.all(c.wallet,2001).map(x=>JSON.parse(x.record));
   if(rs.length>2000)continue;
   const b=fingerprint(rs,accountObservedTrades(rs)),comparison=compareFingerprints(a,b);
   if(!comparison)continue;
   const otherMints=new Set(rs.map(x=>x.mint));
   const sharedMints=[...otherMints].filter(m=>mints.has(m)).length;
   const sizeA=a.fixedSizing.byQuote[0],sizeB=b.fixedSizing.byQuote[0];
   matches.push({wallet:c.wallet,observations:rs.length,...comparison,sharedMints,
    mintJaccard:sharedMints/(mints.size+otherMints.size-sharedMints),
    exactModalQuoteMatch:!!sizeA&&!!sizeB&&sizeA.quote===sizeB.quote&&sizeA.modalRaw===sizeB.modalRaw&&sizeA.decimals===sizeB.decimals&&Number.isInteger(sizeA.decimals)});
  }
  matches.sort((a,b)=>b.similarity-a.similarity||b.dimensions-a.dimensions||a.wallet.localeCompare(b.wallet));
  return {...base,status:'OK',candidatesExamined:candidates.length,comparableCandidates:matches.length,matches:matches.slice(0,10)};
 }
 tokenParticipants(mint,limit=50){
  if(!key(mint))return null;
  return {mint,coverageComplete:false,participants:this.st.tokenWallets.all(mint,Math.max(1,Math.min(100,limit)))};
 }
 status(){
  const now=this.now();
  if(!this.cached||now-this.cachedAt>=1000){
   this.cachedAt=now;this.cached={wallets:Number(this.st.count.get().n),receipts:Number(this.st.tradeCount.get().n),segments:Number(this.st.segmentCount.get().n)};
  }
  return {...this.cached,...this.counters,connected:this.connected,segment:this.connected?this.segment:null,coverageComplete:false,
   source:'ACCEPTED_NATIVE_TRADE_RECEIPTS',netProfitVerified:false,fingerprintVersion:FINGERPRINT_VERSION};
 }
 close(){if(this.connected)this.setConnected(false);this.db.close()}
}
