import {compressJournalDay} from '../mi/journal-archive.mjs';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
const day=process.argv[2];
if(!day){console.error('Usage: npm run mi:archive -- YYYY-MM-DD [journal directory]');process.exitCode=1}else{
 let folder=process.env.MI_JOURNAL_DIR;
 if(!folder)try{const match=readFileSync('.env','utf8').match(/^\s*MI_JOURNAL_DIR\s*=\s*(.+)$/m);if(match)folder=match[1].trim().replace(/^['"]|['"]$/g,'')}catch{}
 try{console.log(JSON.stringify(await compressJournalDay(resolve(process.argv[3]||folder||'.data/mi1/journal'),day),null,2))}
 catch(e){console.error(e.code||e.message);process.exitCode=1}
}
