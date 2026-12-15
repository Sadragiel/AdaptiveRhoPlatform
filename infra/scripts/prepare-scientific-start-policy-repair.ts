/** LOCAL ONLY. Reviewable repair artifact, no SDK/CLI/network, no deployment. */
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchScientificVersionStartPoliciesV2} from '../lib/scientific-start-policy-v2.js';
const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^[0-9]{12}$/);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..');
const baselinePath='artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/ExecutionPlane.redacted.json';
const packetPath='artifacts/step14b/operator-16e4dafd-fb88-4051-9d94-b981e92934a3/packet.redacted.json';
const load=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account));
const baseline=load(baselinePath),packet=load(packetPath),baselineHash=packet.deployment.templates.ExecutionPlane;
const result=patchScientificVersionStartPoliciesV2(baseline,baselineHash);
const changed=Object.keys(baseline.Resources).filter(k=>JSON.stringify(baseline.Resources[k])!==JSON.stringify(result.template.Resources[k]));
assert.deepEqual(changed.sort(),[...result.modified].sort());assert.equal(Object.keys(result.template.Resources).length,Object.keys(baseline.Resources).length);
const directory=join(root,'artifacts/step14b/iam-start-repair-'+randomUUID());mkdirSync(directory);
const save=(name:string,v:any)=>writeFileSync(join(directory,name),JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',{flag:'wx'});
save('ExecutionPlane.redacted.json',result.template);
const review={schema:'14B.version-start-policy-repair.1',localOnly:true,observedAt:new Date().toISOString(),baselinePath,packetPath,
 baselineHash,patchedTemplateHash:contentHash(Buffer.from(JSON.stringify(result.template))),
 stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',region:'us-east-1',modified:result.modified,added:result.added,removed:result.removed,changes:result.changes,
 liveBaselineRevalidationRequired:true,newRunAuthorized:false,oldCampaignConsumed:true};
save('review.redacted.json',review);
console.log(JSON.stringify({directory:relative(root,directory),baselineHash,patchedTemplateHash:review.patchedTemplateHash,modified:result.modified,statementCount:result.changes.length,awsCalls:0},null,2));
