// MI.3R.8B/D — bounded durable native identity index and unresolved receipt spool.
// Node >=22.13 built-in SQLite. Pending observations are session-scoped for live
// admission; retained older rows are audit evidence, not fresh market activity.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
export class NativeStore {
 constructor({file,now=()=>Date.now(),maxPending=250000,retentionMs=86400000}){
  this.now=now;this.maxPending=maxPending;this.retentionMs=retentionMs;
  if(file!==':memory:')mkdirSync(dirname(file),{recursive:true});
  this.db=new DatabaseSync(file);this.session=randomUUID();this.lastPrune=0;
  this.counters={pendingWritten:0,pendingDuplicates:0,pendingDropped:0,pendingExpired:0,pendingTrimmed:0,cacheHits:0,negativeHits:0,writeErrors:0};
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
  this.db.exec(
   'CREATE TABLE IF NOT EXISTS native_identity(mint TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS native_pool(pool TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS native_pool_mint ON native_pool(json_extract(record,\'$.mint\'));'+
   'CREATE TABLE IF NOT EXISTS native_negative(id TEXT PRIMARY KEY, until_ms INTEGER NOT NULL, reason TEXT NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS native_pending(event_key TEXT PRIMARY KEY, session TEXT NOT NULL, target TEXT NOT NULL, received INTEGER NOT NULL, slot INTEGER NOT NULL, record TEXT NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS native_pending_target ON native_pending(session,target,slot,received);'+
   'CREATE INDEX IF NOT EXISTS native_pending_received ON native_pending(received);'+
   'CREATE TABLE IF NOT EXISTS native_quote(mint TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL);'
  );
  const q=s=>this.db.prepare(s);
  this.st={
   identity:q('SELECT record FROM native_identity WHERE mint=?'),
   putIdentity:q('INSERT INTO native_identity VALUES(?,?,?) ON CONFLICT(mint) DO UPDATE SET record=excluded.record,updated=excluded.updated'),
   pool:q('SELECT record FROM native_pool WHERE pool=?'),
   putPool:q('INSERT INTO native_pool VALUES(?,?,?) ON CONFLICT(pool) DO UPDATE SET record=excluded.record,updated=excluded.updated'),
   poolsByMint:q("SELECT record FROM native_pool WHERE json_extract(record,'$.mint')=?"),
   negative:q('SELECT until_ms,reason FROM native_negative WHERE id=? AND until_ms>?'),
   putNegative:q('INSERT INTO native_negative VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET until_ms=excluded.until_ms,reason=excluded.reason'),
   putPending:q('INSERT OR IGNORE INTO native_pending VALUES(?,?,?,?,?,?)'),
   pending:q('SELECT record FROM native_pending WHERE session=? AND target=? AND received>=? ORDER BY slot,received,rowid'),
   clearTarget:q('DELETE FROM native_pending WHERE session=? AND target=?'),
   expire:q('DELETE FROM native_pending WHERE event_key IN (SELECT event_key FROM native_pending WHERE received<? ORDER BY received LIMIT 1000)'),
   expireNegative:q('DELETE FROM native_negative WHERE until_ms<=?'),
   count:q('SELECT COUNT(*) AS n FROM native_pending'),
   trim:q('DELETE FROM native_pending WHERE event_key IN (SELECT event_key FROM native_pending WHERE session<>? OR received<? ORDER BY received,rowid LIMIT ?)'),
   putQuote:q('INSERT INTO native_quote VALUES(?,?,?) ON CONFLICT(mint) DO UPDATE SET record=excluded.record,updated=excluded.updated'),
   quotes:q('SELECT mint,record FROM native_quote ORDER BY updated DESC LIMIT 100'),
   identityCount:q('SELECT COUNT(*) AS n FROM native_identity'),poolCount:q('SELECT COUNT(*) AS n FROM native_pool'),
   negativeCount:q('SELECT COUNT(*) AS n FROM native_negative'),pendingCount:q('SELECT COUNT(*) AS n FROM native_pending WHERE session=?')
  };
  this.pendingSize=Number(this.st.count.get().n);
 }
 read(stmt,key){try{const row=stmt.get(key);return row?JSON.parse(row.record):null}catch{return null}}
 identity(mint){const t=this.read(this.st.identity,mint);if(t)this.counters.cacheHits++;return t}
 pool(key){const p=this.read(this.st.pool,key);if(p)this.counters.cacheHits++;return p}
 poolsFor(mint){return this.st.poolsByMint.all(mint).map(x=>JSON.parse(x.record))}
 putIdentity(t){if(!t?.nativeIdentity||!t.verifiedOnchain)return;try{this.st.putIdentity.run(t.mint,JSON.stringify(t),this.now())}catch{this.counters.writeErrors++}}
 putPool(p){try{this.st.putPool.run(p.pool,JSON.stringify(p),this.now())}catch{this.counters.writeErrors++}}
 negative(id){const row=this.st.negative.get(id,this.now());if(row)this.counters.negativeHits++;return row||null}
 reject(id,reason,ttl=3600000){this.st.putNegative.run(id,this.now()+ttl,reason)}
 append(target,event,ctx){
  if(!ctx.key)return false;
  try{
   if(this.pendingSize>=this.maxPending){this.prune(true);const n=Number(this.st.trim.run(this.session,this.now()-300000,Math.max(1,Math.floor(this.maxPending/20))).changes);this.pendingSize-=n;this.counters.pendingTrimmed+=n}
   if(this.pendingSize>=this.maxPending){this.counters.pendingDropped++;return false}
   const result=this.st.putPending.run(ctx.key,this.session,target,ctx.at,ctx.slot,JSON.stringify({event,ctx}));
   if(result.changes){this.pendingSize++;this.counters.pendingWritten++;return true}
   this.counters.pendingDuplicates++;return false;
  }catch{this.counters.writeErrors++;return false}
 }
 take(target,since){return this.st.pending.all(this.session,target,since).map(x=>JSON.parse(x.record))}
 clear(target){const n=Number(this.st.clearTarget.run(this.session,target).changes);this.pendingSize-=n}
 rotate(){this.session=randomUUID();this.statusCache=null}
 putQuote(mint,info){this.st.putQuote.run(mint,JSON.stringify(info),this.now());this.quoteCache=null}
 quotes(){if(!this.quoteCache)this.quoteCache=this.st.quotes.all().map(r=>({mint:r.mint,...JSON.parse(r.record)}));return this.quoteCache}
 prune(force=false){
  const now=this.now();if(!force&&now-this.lastPrune<60000)return;
  this.lastPrune=now;
  const n=Number(this.st.expire.run(now-this.retentionMs).changes);
  if(n===1000)this.lastPrune=now-59000;
  this.pendingSize-=n;this.counters.pendingExpired+=n;
  this.st.expireNegative.run(now);
  // Capacity pressure may trim only prior sessions or expired live-window
  // rows; current-window drops are explicitly counted. Raw journal remains.
 }
 status(){
  const now=this.now();
  if(!this.statusCache||now-this.statusAt>=1000){
   this.statusAt=now;this.statusCache={livePendingRows:Number(this.st.pendingCount.get(this.session).n),
    identities:Number(this.st.identityCount.get().n),pools:Number(this.st.poolCount.get().n),negativeMappings:Number(this.st.negativeCount.get().n)};
  }
  return {...this.counters,pendingRows:this.pendingSize,...this.statusCache,maxPending:this.maxPending};
 }
 close(){this.db.close()}
}
