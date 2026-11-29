// Windows-only regression for PowerShell StrictMode export.
// Covers the real script with EXACTLY ONE UTC .ndjson journal file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,readdir,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('MI.1 PowerShell ZIP exporter succeeds with a single journal day',
 {skip:process.platform!=='win32',timeout:25000},async()=>{
 const root=fileURLToPath(new URL('../',import.meta.url));
 const script=fileURLToPath(new URL('../scripts/export-mi-audit.ps1',import.meta.url));
 const journalDir=await mkdtemp(join(tmpdir(),'mi1-export-single-day-'));
 const outRelative='audit-exports/mi1-test-'+process.pid+'-'+Date.now();
 const outDir=join(root,...outRelative.split('/'));
 const api=createServer((req,res)=>{
  if(req.url!=='/api/mi/status'){
   res.writeHead(404);res.end();return;
  }
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({
   source:'HELIUS',connectionState:'ACTIVE',
   journal:{directory:journalDir,lost:0,pending:0}
  }));
 });
 try{
  await writeFile(join(journalDir,'2026-11-29.ndjson'),
   JSON.stringify({type:'program_log',at:1795910400000,slot:123})+'\n');
  await mkdir(outDir,{recursive:true});
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  const port=api.address().port;
  const child=spawn('powershell.exe',[
   '-NoProfile','-ExecutionPolicy','Bypass','-File',script,
   '-Port',String(port),'-OutputFolder',outRelative
  ],{cwd:root,windowsHide:true});
  let stdout='',stderr='';
  child.stdout.on('data',b=>stdout+=b.toString());
  child.stderr.on('data',b=>stderr+=b.toString());
  const code=await new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.once('exit',resolve);
  });
  assert.equal(code,0,'PowerShell export error: '+stderr+'\n'+stdout);
  const inventoryCount=stdout.match(/Inventoried data files:\s*(\d+)/);
  assert.ok(inventoryCount,'Missing inventory count in exporter output');
  assert.ok(Number(inventoryCount[1])>=2,'Status and one NDJSON day must be exported');
  const files=await readdir(outDir);
  const zip=files.find(f=>/^meme-mi1-helius-audit-.*\.zip$/.test(f));
  assert.ok(zip,'ZIP archive missing: '+JSON.stringify(files));
  const data=await readFile(join(outDir,zip));
  assert.equal(data.subarray(0,2).toString(),'PK','Expected ZIP archive bytes');
 }finally{
  await new Promise(resolve=>api.close(()=>resolve()));
  await rm(journalDir,{recursive:true,force:true});
  await rm(outDir,{recursive:true,force:true});
 }
});
