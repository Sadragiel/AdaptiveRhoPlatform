import {pathToFileURL} from 'node:url';import {resolve} from 'node:path';
/** Historical pricing replay ONLY. Production rate expiry is never extended. */
export const archivedDryRunArgs=(script:string,mode:'historical'|'expired'='historical')=>[
 '--import','tsx','--import',pathToFileURL(resolve(__dirname,'archived-dry-run-clock.mjs')).href+'?mode='+mode,script,'--dry-run'];
