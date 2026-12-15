import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const root=resolve(__dirname,'../..');
const policy=JSON.parse(readFileSync(resolve(root,'docs/aws/pre-pilot-publication-policy.proposed.json'),'utf8'));
const manifest=JSON.parse(readFileSync(resolve(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4/manifest.json'),'utf8'));

test('pre-pilot publication proposal grants only the frozen settings and campaign launch-plan prefix',()=>{
 const bucket='arn:aws:s3:::adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1';
 const settings=manifest.settings.map((s:any)=>`${bucket}/${s.key}`);
 const plan=`${bucket}/scientific-v2/launch-plans/${manifest.campaign}/*.json`;
 assert.equal(policy.Version,'2012-10-17');
 assert.equal(policy.Statement.length,3);
 const [read,put,list]=policy.Statement;
 assert.deepEqual(read.Action,['s3:GetObject','s3:GetObjectVersion']);
 assert.equal(put.Action,'s3:PutObject');
 assert.equal(list.Action,'s3:ListBucket');
 assert.deepEqual(read.Resource,[...settings,plan]);
 assert.deepEqual(put.Resource,[...settings,plan]);
 assert.equal(list.Resource,bucket);
 assert.deepEqual(list.Condition.StringLike['s3:prefix'],[...manifest.settings.map((s:any)=>s.key),`scientific-v2/launch-plans/${manifest.campaign}/*.json`]);
 for(const statement of policy.Statement)assert.equal(statement.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');
 assert.equal(put.Condition.StringEquals['s3:if-none-match'],'*');
});

test('pre-pilot publication proposal fits one managed-policy version and grants no runtime actions',()=>{
 const compact=JSON.stringify(policy);
 assert(compact.length<=6144,`managed policy is ${compact.length} characters`);
 assert(!/ecs:|states:|lambda:|dynamodb:|iam:|cloudformation:|ecr:/i.test(compact));
 assert.equal(manifest.campaign,'v2-pilot-20260918-d');
 assert.equal(manifest.settings.length,7);
});
