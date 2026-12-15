import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Static release-runner boundary checks complement the behavioral pure-template
// tests. These do not simulate IAM or invoke any AWS/Docker operation.
const source=readFileSync(resolve(__dirname,'../scripts/prepare-adaptive-host-release.ts'),'utf8');
test('host PREPARE runner has no deployment, IAM-policy or workload operation in its CLI allowlist',()=>{
 const allowed=source.match(/const allowed=new Set\(\[([\s\S]*?)\]\);/)![1].match(/'[^']+'/g)!.map(s=>s.slice(1,-1));
 assert.equal(allowed.filter(s=>s==='cloudformation:create-change-set').length,1);
 for(const forbidden of ['cloudformation:execute-change-set','cloudformation:update-stack','iam:put-role-policy',
  'iam:create-policy-version','ecr:set-repository-policy','lambda:invoke','ecs:run-task','stepfunctions:start-execution'])assert(!allowed.includes(forbidden));
 assert(source.includes("['local','publish','prepare','review'].includes(mode)"));
});
test('release runner fences uncertain writes and never uploads zero-account previews',()=>{
 for(const marker of ["!existsSync(join(dir,'push-intent.json'))","!existsSync(join(dir,'scope.json'))","IfNoneMatch:'*'",
  "save('push-intent'","save('upload-intent'","save('create-intent'","UsePreviousValue=true",'CAPABILITY_NAMED_IAM'])assert(source.includes(marker));
 assert(source.indexOf("save('push-intent'")<source.indexOf("await promisify(execFile)('docker',['push'"));
 assert(source.indexOf("save('upload-intent'")<source.indexOf('s3.send(new PutObjectCommand'));
 assert(source.includes('return plan(baseline,summary,readback,account)'));
 assert(source.includes("assert.equal(contentHash(raw),pin.config)"));
});
test('campaign inspection is a consistent bounded query of exact approved names, not a scan',()=>{
 const gate=readFileSync(resolve(__dirname,'../scripts/inspect-adaptive-host-release.ts'),'utf8');
 assert(gate.includes("'--consistent-read','--limit','1','--no-paginate'"));
 assert(!gate.includes("'dynamodb:scan'"));
 const policy=JSON.parse(readFileSync(resolve(__dirname,'../../docs/aws/step14b-adaptive-host-release-inspection-policy.json'),'utf8'));
 const s=policy.Statement.find((x:any)=>x.Sid==='InspectOnlyApprovedAdaptiveAcceptanceCampaignNames');
 assert.equal(s.Action,'dynamodb:Query');assert.equal(s.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');
 assert.deepEqual(s.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],[
  'SCIENTIFIC_CAMPAIGN#v2-adaptive-acceptance-20260917','ADAPTIVE_CAMPAIGN#adaptive-acceptance-20260917']);
 assert.equal(s.Condition.Null['dynamodb:LeadingKeys'],'false');
});
test('local image inspection uses the immutable index and still validates the approved tag',()=>{
 assert(source.includes("command('docker',['image','inspect',pin.index])"));
 assert(source.includes('assert.equal(local.Id,pin.index)'));
 assert(source.includes('local.RepoTags?.includes(pin.local)'));
 assert(!source.includes("command('docker',['image','inspect',pin.local])"));
});
