import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('server starts in demo mode without startup ReferenceError',async()=>{
 const cwd=fileURLToPath(new URL('../',import.meta.url));
 const child=spawn(process.execPath,['server.mjs','--demo'],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:''},
  stdio:['ignore','pipe','pipe']
 });
 const result=await new Promise((resolve,reject)=>{
  let done=false,stdout='',stderr='';
  const finish=(error,output)=>{
   if(done)return;
   done=true;
   clearTimeout(timer);
   if(error)reject(error);else resolve(output);
  };
  const timer=setTimeout(()=>finish(new Error('Server startup timed out: '+stderr)),7000);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data',part=>{
   stdout+=part;
   if(stdout.includes('MEME Radar research engine'))finish(null,stdout);
  });
  child.stderr.on('data',part=>{stderr+=part});
  child.on('error',err=>finish(err));
  child.on('exit',(code,signal)=>{
   if(!done)finish(new Error('Server exited before startup (code='+code+', signal='+signal+'): '+stderr));
  });
 });
 assert.match(result,/MEME Radar research engine/);
 child.kill('SIGTERM');
});
