// RUST.0: offline file preservation, byte verification and independent read-only audit.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,readdir,lstat,stat,copyFile,readFile,writeFile,realpath} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute,sep,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
export const REFERENCE_COMMIT='d10bc3c20aa4af17ebf61fd207c6bcc284d69dd0';
export const REQUIRED=['mi3/native.sqlite','mi4/wallets.sqlite','mi3/tokens.json','mi2/daily-usage.json'];
const inside=(parent,child)=>{const p=relative(parent,child);return p===''||(!isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep))};
export async function sha256(file){const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex')}
async function inventory(root,dir=root){
 const out=[];for(const e of await readdir(dir,{withFileTypes:true})){
  const p=join(dir,e.name),s=await lstat(p);if(s.isSymbolicLink())throw Error('SYMLINK_NOT_ALLOWED');
  if(s.isDirectory())out.push(...await inventory(root,p));
  else if(s.isFile())out.push({path:relative(root,p).split(sep).join('/'),bytes:s.size,mtimeMs:s.mtimeMs});
  else throw Error('UNSUPPORTED_FILE_TYPE');
 }return out.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
}
const validateLayout=rows=>{const paths=new Set(rows.map(r=>r.path));for(const p of REQUIRED)if(!paths.has(p))throw Error('REQUIRED_DATA_MISSING: '+p);if(!rows.some(r=>r.path.startsWith('mi1/journal/')&&/\.ndjson(?:\.gz)?$/.test(r.path)))throw Error('RETAINED_JOURNAL_MISSING')};
export async function createSnapshot(source,dest){
 source=await realpath(source);if(!(await stat(source)).isDirectory())throw Error('DATA_NOT_DIRECTORY');
 dest=resolve(dest);if(inside(source,dest)||inside(dest,source))throw Error('BACKUP_AND_SOURCE_MUST_BE_SEPARATE');
 // Resolve the nearest existing ancestor before creating any directory. A
 // symlinked destination parent must not allow writes inside the source.
 let ancestor=dirname(dest);while(true){try{await lstat(ancestor);break}catch(e){if(e.code!=='ENOENT')throw e;const up=dirname(ancestor);if(up===ancestor)throw e;ancestor=up}}
 dest=resolve(await realpath(ancestor),relative(ancestor,dest));
 if(inside(source,dest)||inside(dest,source))throw Error('BACKUP_AND_SOURCE_MUST_BE_SEPARATE');
 await mkdir(dirname(dest),{recursive:true});
 if(inside(source,dest)||inside(dest,source))throw Error('BACKUP_AND_SOURCE_MUST_BE_SEPARATE');
 const before=await inventory(source);validateLayout(before);
 await mkdir(dest); // refuse existing destinations
 const data=join(dest,'data');await mkdir(data);
 const records=[];
 for(const r of before){
  const input=join(source,r.path),output=join(data,r.path);
  await mkdir(dirname(output),{recursive:true});await copyFile(input,output);
  const [a,b]=await Promise.all([sha256(input),sha256(output)]);
  if(a!==b||(await stat(output)).size!==r.bytes)throw Error('COPY_HASH_MISMATCH: '+r.path);
  records.push({path:r.path,bytes:r.bytes,sha256:a});
 }
 const after=await inventory(source);
 if(JSON.stringify(before)!==JSON.stringify(after))throw Error('SOURCE_CHANGED_DURING_COPY_STOP_COLLECTOR');
 // Recheck source content, not only file size/mtime, before publishing manifest.
 for(const r of records)if(await sha256(join(source,r.path))!==r.sha256)throw Error('SOURCE_CHANGED_DURING_COPY_STOP_COLLECTOR');
 const manifest={schema:'RUST0-BACKUP-1',referenceCommit:REFERENCE_COMMIT,createdAt:new Date().toISOString(),files:records,totalBytes:records.reduce((n,r)=>n+r.bytes,0),copyVerified:true,offlineRequired:true,credentialsIncluded:false};
 await writeFile(join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return manifest;
}
export async function verifySnapshot(dest){
 dest=await realpath(dest);const data=join(dest,'data'),manifest=JSON.parse(await readFile(join(dest,'manifest.json'),'utf8'));
 if(manifest.schema!=='RUST0-BACKUP-1'||manifest.referenceCommit!==REFERENCE_COMMIT||!manifest.copyVerified||!Array.isArray(manifest.files))throw Error('INVALID_BACKUP_MANIFEST');
 if(!(await lstat(data)).isDirectory())throw Error('INVALID_BACKUP_DATA_DIRECTORY');
 const current=await inventory(data);validateLayout(current);
 if(current.length!==manifest.files.length)throw Error('BACKUP_FILE_SET_MISMATCH');
 for(let i=0;i<current.length;i++){
  const a=current[i],b=manifest.files[i];
  if(a.path!==b.path||a.bytes!==b.bytes||await sha256(join(data,a.path))!==b.sha256)throw Error('BACKUP_HASH_MISMATCH: '+a.path);
 }
 if(manifest.totalBytes!==current.reduce((n,r)=>n+r.bytes,0))throw Error('BACKUP_SIZE_MISMATCH');
 return manifest;
}
function cli(){
 const args=process.argv.slice(2),command=args.shift(),dest=args.shift();
 if(!['backup','verify'].includes(command)||!dest||args.length&&!(command==='backup'&&args.length===2&&args[0]==='--data'))throw Error('Usage: rust0-preservation.mjs backup DEST [--data SOURCE] | verify DEST');
 return command==='backup'?createSnapshot(args[1]||'.data',dest):verifySnapshot(dest);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const m=await cli();console.log(JSON.stringify({verified:true,files:m.files.length,totalBytes:m.totalBytes,referenceCommit:m.referenceCommit},null,2))}catch(e){console.error(e.message);process.exitCode=1}
}
