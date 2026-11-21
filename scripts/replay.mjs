#!/usr/bin/env node
// Usage:
//   npm.cmd run replay -- <MINT>
//   npm.cmd run replay -- <MINT> --out .data/replays/mint.json
//   npm.cmd run replay -- <MINT> --dir .data/journal
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {isValidMint} from '../journal.mjs';
import {replayMint} from '../replay.mjs';

const args=process.argv.slice(2);
const mint=args.find(x=>!x.startsWith('-'));
function option(flag,defaultValue=null){
 const i=args.indexOf(flag);return i<0?defaultValue:args[i+1]||defaultValue;
}
if(!isValidMint(mint)){
 process.stderr.write('Usage: npm.cmd run replay -- <SOLANA_MINT> [--dir .data/journal] [--out .data/replays/result.json]\n');
 process.exitCode=2;
}else{
 try{
  const data=await replayMint(mint,{directory:option('--dir','.data/journal')});
  const pretty=JSON.stringify(data,null,2)+'\n';
  const out=option('--out');
  if(out){
   const file=resolve(out);await mkdir(dirname(file),{recursive:true});
   await writeFile(file,pretty,'utf8');
   process.stdout.write('Replay saved: '+file+'\n');
  }else process.stdout.write(pretty);
 }catch(e){
  process.stderr.write('Replay failed: '+String(e?.message||e)+'\n');
  process.exitCode=1;
 }
}
