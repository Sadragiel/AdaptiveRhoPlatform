import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {adaptiveGatewayImagePolicy} from '../lib/adaptive-foundation-template.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const load=(name:string)=>JSON.parse(readFileSync(resolve(__dirname,'../../docs/aws/'+name),'utf8'));
test('foundation CFN proposed additions are scoped, bounded and contain no invocation or IAM authority',()=>{
 const policy=load('step14b-adaptive-foundation-cfn-additions.json');
 assert.equal(policy.Version,'2012-10-17');assert.equal(policy.Statement.length,5);
 assert(JSON.stringify(policy).length<6144);const seen=new Set();
 for(const s of policy.Statement){assert(!seen.has(s.Sid));seen.add(s.Sid);assert.equal(s.Effect,'Allow');
  for(const r of [s.Resource].flat())assert(/^arn:aws:(lambda|ecs):us-east-1:ACCOUNT_ID:(function:adaptive-rho-dev-adaptive-gateway(:worker-ingress)?|task-definition\/adaptive-rho-dev-adaptive-execution:\*)$/.test(r));
  assert.equal(s.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');
  for(const action of s.Action instanceof Array?s.Action:[s.Action])assert(!/^(iam:|sts:)|Invoke|RunTask|StartExecution|Update/.test(action));
 }
 assert.equal(policy.Statement.find((s:any)=>s.Action==='lambda:CreateFunctionUrlConfig').Condition.StringEquals['lambda:FunctionUrlAuthType'],'AWS_IAM');
});
test('inspection addition retains read-only contract and does not grant broad role or image-policy rights',()=>{
 const s=load('step14b-adaptive-foundation-inspection-additions.json');assert.equal(s.length,1);
 assert.deepEqual(s[0].Action,['lambda:GetFunctionConcurrency','lambda:GetAlias','lambda:GetFunctionUrlConfig']);
 assert.equal(s[0].Resource.length,2);assert(s[0].Resource.every((r:string)=>r.includes(':function:adaptive-rho-dev-adaptive-gateway')&&!r.includes('*')));
});
test('manual ECR statement is exactly the user-approved builder append, with no Resource field',()=>{
 const statement=JSON.parse(JSON.stringify(load('step14b-adaptive-foundation-ecr-statement.json')).replaceAll('ACCOUNT_ID','000000000000'));
 const baseline={Version:'2012-10-17',Statement:[]};
 const expected=adaptiveGatewayImagePolicy(baseline,contentHash(Buffer.from(JSON.stringify(baseline))),'000000000000');
 assert.deepEqual(statement,expected.Statement[0]);assert.equal(statement.Resource,undefined);
});
