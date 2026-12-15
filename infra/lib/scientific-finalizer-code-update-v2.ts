import assert from 'node:assert/strict';
import {finalizerResourcesV2,type FinalizerDeploymentV2} from './scientific-finalizer-resources-v2.js';

/** Offline code-only update. Preserve old published version and every existing
 * resource except Function.Code; add a distinct checksum-bound version. */
export function finalizerCodeUpdateV2(template:Record<string,any>,previous:FinalizerDeploymentV2,next:FinalizerDeploymentV2){
 const oldResources=finalizerResourcesV2(previous),newResources=finalizerResourcesV2(next);
 const {code:oldCode,...oldSettings}=previous,{code:newCode,...newSettings}=next;
 assert.deepEqual(newSettings,oldSettings,'code update cannot change configuration');
 assert.notEqual(newCode.sha256Base64,oldCode.sha256Base64,'new code required');
 for(const [id,resource] of Object.entries(oldResources))assert.deepEqual(template.Resources?.[id],resource,'unexpected finalizer baseline');
 const id='ScientificV2FinalizerEnvelopeVersion'+Buffer.from(newCode.sha256Base64,'base64').toString('hex');
 assert.ok(!Object.hasOwn(template.Resources,id),'version already exists');
 const copy=structuredClone(template);
 copy.Resources.ScientificV2FinalizerFunction.Properties.Code=structuredClone(newResources.ScientificV2FinalizerFunction.Properties.Code);
 copy.Resources[id]=structuredClone(newResources.ScientificV2FinalizerVersion);
 return {template:copy,versionLogicalId:id};
}
