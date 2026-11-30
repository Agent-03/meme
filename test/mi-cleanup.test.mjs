import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile,access} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
test('repository has only the native runtime and no retired strategy entry points',async()=>{
 const files=await readdir(root);
 assert.equal(files.some(f=>f.endsWith('.mjs')),false);
 await assert.rejects(access(new URL('public/',root)),{code:'ENOENT'});
 const pkg=JSON.parse(await readFile(new URL('package.json',root),'utf8'));
 assert.equal(pkg.scripts.start,'node mi/server.mjs');
 assert.equal(pkg.scripts['mi:start'],pkg.scripts.start);
 for(const key of ['demo','replay','validate','sentiment:replay','legacy:start','legacy:audit:export']){
  assert.equal(Object.hasOwn(pkg.scripts,key),false,key);
 }
 const tests=await readdir(new URL('test/',root));
 assert.ok(tests.every(f=>/^mi.*\.test\.mjs$/.test(f)),tests.join(', '));
 const scripts=await readdir(new URL('scripts/',root));
 assert.ok(scripts.every(f=>f.includes('mi')),scripts.join(', '));
 const env=await readFile(new URL('.env.example',root),'utf8');
 assert.match(env,/^PORT=8788$/m);
 assert.doesNotMatch(env,/^(FIRST_ALERT|PAPER_|EARLY_ENTRY|SELECTIVE_|DR_)/m);
});
