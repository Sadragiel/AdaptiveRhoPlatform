import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';

/**
 * Returns the deterministic local source boundary that is cryptographically
 * bound into an adaptive grouped-cutover approval.  Hashing the complete lib
 * and support trees deliberately favours a slightly wider invalidation
 * boundary over silently omitting a transitive release dependency.
 */
export function adaptiveReleaseSourceInventoryPaths(root:string){
 const absoluteRoot=resolve(root),roots=['infra/lib','infra/scripts/support'];
 const paths=roots.flatMap(directory=>readdirSync(join(absoluteRoot,directory),{recursive:true,withFileTypes:true})
  .filter(entry=>entry.isFile()&&entry.name.endsWith('.ts'))
  .map(entry=>relative(absoluteRoot,join(entry.parentPath,entry.name)).split(sep).join('/')));
 paths.push('infra/scripts/prepare-adaptive-release-execution-proposal-local.ts','infra/scripts/run-adaptive-release-production.ts');
 const unique=[...new Set(paths)].sort();
 assert(unique.length===paths.length,'adaptive release source inventory contains duplicate paths');
 for(const required of [
  'infra/lib/adaptive-runtime-renewal.ts',
  'infra/scripts/support/adaptive-runtime-release-ports.ts',
  'infra/scripts/support/adaptive-release-source-inventory.ts',
  'infra/scripts/support/adaptive-release-milestone-history.ts',
  'infra/scripts/run-adaptive-release-production.ts',
 ]) assert(unique.includes(required),`adaptive release source inventory omits ${required}`);
 return unique;
}
