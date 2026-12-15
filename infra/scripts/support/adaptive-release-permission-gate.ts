/** Live effective-policy identity gate for every CFN phase. It does not claim
 * that a document grants an action by name; AWS remains authoritative. It
 * proves the two reviewed principals have not changed since approval. */
import assert from 'node:assert/strict';import {releaseHash} from '../../lib/adaptive-release-transaction.js';import {readAdaptiveReleasePermissions} from './adaptive-release-permission-readback.js';import type {ReleaseAwsCall,ReleaseCfnDependencies,ReleaseCfnContext} from './adaptive-release-cfn-transport.js';
export function createAdaptiveReleasePermissionGate(input:{account:string;expectedHash:string;call:ReleaseAwsCall;now:()=>number}):ReleaseCfnDependencies['permissions']{
 assert.match(input.account,/^\d{12}$/);assert.match(input.expectedHash,/^sha256:[a-f0-9]{64}$/);
 return async(context:ReleaseCfnContext)=>{const observed=await readAdaptiveReleasePermissions(input.account,input.call);assert.equal(observed.hash,input.expectedHash,'live release policies changed after approval');
  return {at:input.now(),inputHash:releaseHash(context.input),policyReadbackHash:observed.hash};};
}
