import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve,join} from 'node:path';
import {observerRepairPermissionProposalV2} from '../lib/scientific-repair-permission-proposal-v2.js';
import {prepareScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),oldDir='artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56',newDir='artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266';
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8'));
function f(){return {p:read('docs/aws/step14b-campaign-renewal-publication-policy.json'),q:read('docs/aws/step14b-campaign-renewal-inspection-policy.json'),old:read(oldDir+'/manifest.json'),next:read(newDir+'/manifest.json')};}
test('proposal binds exactly seven new settings/one plan prefix and two read-only keys, without write expansion',()=>{
 const i=f(),before=JSON.stringify(i),r=observerRepairPermissionProposalV2(i.p,i.q,i.old,i.next);assert.equal(JSON.stringify(i),before);
 assert.equal(JSON.stringify(r.publication).includes(i.old.campaign),false);assert.equal(r.publication.Statement[0].Resource.length,8);
 assert.equal(r.publication.Statement[1].Condition.StringEquals['s3:if-none-match'],'*');assert.deepEqual(r.inspection.Statement.slice(1),i.q.Statement.slice(1));
 assert.deepEqual(r.inspection.Statement[0].Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],['SCIENTIFIC_CAMPAIGN#'+i.old.campaign,'ADMISSION#'+i.old.campaign,'SCIENTIFIC_CAMPAIGN#'+i.next.campaign,'ADMISSION#'+i.next.campaign]);
 assert(!JSON.stringify(r).includes('dynamodb:PutItem'));for(const x of [r.publication,r.inspection])assert(JSON.stringify(x).replaceAll('<ACCOUNT_ID>','000000000000').length<=6144);
});
test('proposal rejects source drift, wrong identity, duplicated files and broader settings paths',()=>{
 for(const mutate of [(i:any)=>{i.p.Statement[1].Action='s3:*';},(i:any)=>{i.next.campaign=i.old.campaign;},(i:any)=>{i.next.settings[0].key+='*';},(i:any)=>{i.next.settings[1].file=i.next.settings[0].file;},(i:any)=>{i.q.Statement[0].Condition.Null['dynamodb:LeadingKeys']='true';}]){const i=f();mutate(i);assert.throws(()=>observerRepairPermissionProposalV2(i.p,i.q,i.old,i.next));}
});
test('frozen new settings change only experiment identity and match most recent consumed scope',()=>{
 const i=f(),plan=JSON.parse(readFileSync(join(root,oldDir,'publication/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>','000000000000'));
 const prepared=prepareScientificCampaignRenewalV2(readFileSync(join(root,oldDir,'validator-package/validator-scope.json')),i.old.scopeHash,plan,i.old.settings.map((s:any)=>({stage:s.stage,file:s.file.split('/').at(-1),body:readFileSync(join(root,oldDir,s.file))})),i.next.campaign);
 assert.equal(prepared.scopeHash,i.next.scopeHash);assert.deepEqual(Buffer.from(prepared.scopeBytes),readFileSync(join(root,newDir,'validator-package/validator-scope.json')));
 for(const s of prepared.settings){const actual=readFileSync(join(root,newDir,'settings',s.file));assert.deepEqual(actual,Buffer.from(s.body));assert.equal(contentHash(actual),s.sha256);assert.equal(i.next.settings.find((x:any)=>x.file==='settings/'+s.file).version_id,null);}
 assert.equal(i.next.deadline,null);assert.equal(i.next.launchAuthorized,false);
});
