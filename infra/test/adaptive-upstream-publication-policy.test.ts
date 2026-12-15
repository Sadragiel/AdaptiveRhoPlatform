import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const root=resolve(__dirname,'../..'),load=(p:string)=>JSON.parse(readFileSync(resolve(root,p),'utf8'));
const policy=load('docs/aws/step14b-adaptive-upstream-settings-publication-policy.proposed.json');
const manifest=load('artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03/manifest.json');
test('publication proposal grants exactly seven frozen settings and no other service',()=>{
 const bucket='arn:aws:s3:::adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1';
 assert.equal(policy.Version,'2012-10-17');assert.equal(policy.Statement.length,3);
 const [read,put,list]=policy.Statement,keys=manifest.settings.map((s:any)=>s.key);
 assert.equal(new Set(keys).size,7);
 assert.deepEqual(read.Action,['s3:GetObject','s3:GetObjectVersion']);
 assert.equal(put.Action,'s3:PutObject');assert.equal(list.Action,'s3:ListBucket');
 for(const s of [read,put])assert.deepEqual(s.Resource,keys.map((k:string)=>bucket+'/'+k));
 assert.equal(list.Resource,bucket);assert.deepEqual(list.Condition.StringEquals['s3:prefix'],keys);
 for(const s of policy.Statement){assert.equal(s.Effect,'Allow');assert.equal(s.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');}
 assert(!JSON.stringify(policy).includes('launch-plans'));
});
test('PUT requires the no-overwrite header and policy fits managed policy limit',()=>{
 assert.deepEqual(policy.Statement[1].Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1','s3:if-none-match':'*'}});
 assert(JSON.stringify(policy).length<6144);
 assert.equal(JSON.stringify(policy).length,5559);
});
