/** Generate proposals from captured evidence; NEVER applies IAM changes. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';
import {observerRepairPermissionProposalV2} from '../lib/scientific-repair-permission-proposal-v2.js';
assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..');
const dir=join(root,'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266');
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
const p=read('docs/aws/step14b-campaign-renewal-publication-policy.json'),q=read('docs/aws/step14b-campaign-renewal-inspection-policy.json');
const capture=JSON.parse(readFileSync(join(dir,'preflight-permissions-efe391bf-19f1-4e6b-88e9-ec3b3c8279f3-2.json'),'utf8'));
assert.deepEqual(capture.checks[1].value.version.Document,p);
const result=observerRepairPermissionProposalV2(p,q,read('artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56/manifest.json'),JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')));
for(const [name,doc]of Object.entries(result)){const file=`docs/aws/step14b-observer-repair-${name}-policy.proposed.json`;writeFileSync(join(root,file),JSON.stringify(doc,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({file,charactersAfterAccountReplacement:JSON.stringify(doc).replaceAll('<ACCOUNT_ID>','000000000000').length,applied:false}));}
