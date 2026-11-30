// PERF.6: lossless, bounded-memory archival. Never remove or overwrite originals.
import {createReadStream,createWriteStream} from 'node:fs';
import {stat,link,unlink,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createGzip,createGunzip} from 'node:zlib';
import {Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {safeDay} from './journal.mjs';
export async function compressJournalDay(directory,day,{now=Date.now()}={}){
 if(!safeDay(day)||day>=new Date(now).toISOString().slice(0,10))throw Error('ARCHIVE_REQUIRES_PAST_UTC_DAY');
 const source=join(directory,day+'.ndjson'),dest=source+'.gz',tmp=dest+'.'+randomUUID()+'.partial';
 await mkdir(directory,{recursive:true});
 const before=await stat(source);if(!before.isFile())throw Error('INVALID_JOURNAL_SOURCE');
 const existing=await stat(dest).catch(e=>{if(e.code==='ENOENT')return null;throw e});
 if(existing)throw Error('ARCHIVE_ALREADY_EXISTS');
 const original=createHash('sha256'),verified=createHash('sha256');let bytes=0,verifiedBytes=0;
 try{
  await pipeline(createReadStream(source),new Transform({transform(chunk,encoding,cb){original.update(chunk);bytes+=chunk.length;cb(null,chunk)}}),createGzip({level:3}),createWriteStream(tmp,{flags:'wx'}));
  await pipeline(createReadStream(tmp),createGunzip(),new Writable({write(chunk,encoding,cb){verified.update(chunk);verifiedBytes+=chunk.length;cb()}}));
  const after=await stat(source),hash=original.digest('hex'),replayHash=verified.digest('hex');
  if(before.size!==bytes||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ino!==before.ino||verifiedBytes!==bytes||hash!==replayHash)throw Error('ARCHIVE_VERIFICATION_FAILED_OR_SOURCE_CHANGED');
  const compressedBytes=(await stat(tmp)).size;
  // Same-directory hard link publishes atomically and will not overwrite an
  // existing archive. On unsupported filesystems fail without deleting data.
  await link(tmp,dest);
  return {day,sourceBytes:bytes,compressedBytes,sha256:hash,verified:true,originalRetained:true,archive:dest};
 }finally{await unlink(tmp).catch(()=>{})}
}
