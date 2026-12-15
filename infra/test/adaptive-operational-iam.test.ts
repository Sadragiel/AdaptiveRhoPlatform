import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {adaptiveOperationalIam} from '../lib/adaptive-operational-iam.js';
import {adaptiveDpAssemblyHash,adaptiveWorkerEvidenceHashes} from '../lib/adaptive-dp-iam.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const a='000000000000',profile=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/adaptive-retained-host-release-20260917/verified.json'),'utf8').replaceAll('<ACCOUNT_ID>',a)).readback.profile,
 reference=JSON.stringify({key:`adaptive-launch/${profile.parentCampaign}/${'a'.repeat(64)}.json`,version:'SYNTHETIC',sha256:'sha256:'+'a'.repeat(64),bytes:1}),
 input={profile,configurationHash:'sha256:'+'b'.repeat(64),month:'2026-09',controllerWorkflowArn:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller:17`,launchReference:reference},
 policies=()=>adaptiveOperationalIam(structuredClone(input)),actions=(d:any)=>d.Statement.flatMap((s:any)=>s.Action);
test('only controller can launch ECS; only launch host can start workflow or reserve month',()=>{
 const all=policies();
 for(const role of ['controller','gateway','completion','launch','worker','watchdogAdditional'] as const){const act=actions(all[role]);
  assert.equal(act.includes('ecs:RunTask'),role==='controller');assert.equal(act.includes('states:StartExecution'),role==='launch');
  assert.equal(act.includes('iam:PassRole'),role==='controller');assert.equal(act.includes('states:SendTaskSuccess'),role==='completion');
  assert(!act.some((s:string)=>s==='*'||s.endsWith(':*')||/Delete|CreateFunction|UpdateFunction|PutRole|AttachRole|CreateChangeSet|ExecuteChangeSet/.test(s)));
  const writes=all[role].Statement.filter((s:any)=>s.Action.includes('dynamodb:UpdateItem'));
  assert.equal(writes.some((s:any)=>JSON.stringify(s.Condition).includes('MONTH#')),role==='launch');
 }
});
test('gateway URL IAM requires both URL-specific actions, no ordinary Lambda call',()=>{
 const worker=policies().worker.Statement,url=worker.find(s=>s.Sid==='UseIamGatewayUrl')!,invoke=worker.find(s=>s.Sid==='InvokeOnlyViaGatewayUrl')!;
 assert.equal(url.Resource,`arn:aws:lambda:us-east-1:${a}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`);
 assert.deepEqual(url.Action,['lambda:InvokeFunctionUrl']);assert.equal(url.Condition.StringEquals['lambda:FunctionUrlAuthType'],'AWS_IAM');
 assert.deepEqual(invoke.Action,['lambda:InvokeFunction']);assert.equal(invoke.Condition.Bool['lambda:InvokedViaFunctionUrl'],'true');
});
test('worker has campaign-prefixed DP and input/result namespaces but no control-table access',()=>{
 const d=policies().worker,raw=JSON.stringify(d),dp=d.Statement.find(s=>s.Sid==='AdaptiveCampaignPointsOnly')!;
 assert(!raw.includes('control-metadata'));assert(!raw.includes('as-*'));assert(!raw.includes('/configuration/'));
 assert.equal(dp.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'].length,1);
 assert(dp.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'][0].startsWith(`adaptive-dp-14B.1|${profile.adaptiveCampaign}|`));
});
test('qualified worker DP policy binds the ordered assembly inventory rather than the entry DLL',()=>{
 const pins={
  'AdaptiveRho.Worker.dll':profile.runtime.workerDllSha256,
  'AdaptiveRho.Worker.deps.json':'sha256:'+'1'.repeat(64),
  'AdaptiveRho.Parallel.dll':'sha256:'+'2'.repeat(64),
 };
 const manifest={schemaVersion:'14B.adaptive-worker-runtime.1',pins};
 const evidence={schemaVersion:'14B.adaptive-dp-assembly-evidence.1',imageDigest:profile.runtime.imageDigest,manifest,
  runtimeManifestSha256:contentHash(Buffer.from(JSON.stringify(manifest)))};
 const {assemblyHash:workerAssemblySha256,runtimeInventoryHash}=adaptiveWorkerEvidenceHashes(evidence,profile.runtime);
 assert.equal(runtimeInventoryHash,contentHash(Buffer.from(JSON.stringify({
  'AdaptiveRho.Parallel.dll':pins['AdaptiveRho.Parallel.dll'],
  'AdaptiveRho.Worker.deps.json':pins['AdaptiveRho.Worker.deps.json'],
  'AdaptiveRho.Worker.dll':pins['AdaptiveRho.Worker.dll'],
 }))));
 const changed={...manifest,pins:{...pins,'AdaptiveRho.Worker.deps.json':'sha256:'+'3'.repeat(64)}};
 const changedHashes=adaptiveWorkerEvidenceHashes({...evidence,manifest:changed,
  runtimeManifestSha256:contentHash(Buffer.from(JSON.stringify(changed)))},profile.runtime);
 assert.equal(changedHashes.assemblyHash,workerAssemblySha256);
 assert.notEqual(changedHashes.runtimeInventoryHash,runtimeInventoryHash);
 assert.equal(workerAssemblySha256,contentHash(Buffer.from('AdaptiveRho.Parallel.dll:'+'2'.repeat(64)+
  '\nAdaptiveRho.Worker.dll:'+profile.runtime.workerDllSha256.slice(7))));
 assert.notEqual(workerAssemblySha256,profile.runtime.workerDllSha256);
 const before=policies(),after=adaptiveOperationalIam({...structuredClone(input),workerAssemblySha256});
 const dp=before.worker.Statement.find(s=>s.Sid==='AdaptiveCampaignPointsOnly')!;
 dp.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'][0]=
  `adaptive-dp-14B.1|${profile.adaptiveCampaign}|*|dp-shared-14A.1|${profile.runtime.codeRevision}|${workerAssemblySha256.slice(7)}`;
 assert.deepEqual(after,before);
 assert.throws(()=>adaptiveDpAssemblyHash({...evidence,imageDigest:'sha256:'+'0'.repeat(64)},profile.runtime),/different worker image/);
 assert.throws(()=>adaptiveDpAssemblyHash({...evidence,runtimeManifestSha256:'sha256:'+'0'.repeat(64)},profile.runtime),/manifest hash mismatch/);
 assert.throws(()=>adaptiveDpAssemblyHash(evidence,{...profile.runtime,workerDllSha256:'sha256:'+'0'.repeat(64)}),/worker DLL drift/);
});
test('transaction actions use real item IAM actions and require nonempty partition keys',()=>{
 const p=policies();for(const role of ['controller','gateway','completion','launch','watchdogAdditional'] as const)for(const s of p[role].Statement){
  assert(!s.Action.includes('dynamodb:TransactWriteItems'));
  if(s.Action.some((a:string)=>a.startsWith('dynamodb:'))){assert.equal(s.Condition.Null['dynamodb:LeadingKeys'],'false');
   const keys=(s.Condition['ForAllValues:StringLike']??s.Condition['ForAllValues:StringEquals'])['dynamodb:LeadingKeys'];
   assert(keys.every((k:string)=>k!=='*'&&!k.includes('v2-*')));}
 }
 assert(!actions(p.watchdogAdditional).includes('dynamodb:Scan'));assert(p.caveats.some(s=>s.includes('legacy cleanup')));
});
test('launch can fence the exact shared-capacity row required before controller start',()=>{
 const read=policies().launch.Statement.find(s=>s.Sid==='ReadAndFenceBoundRows')!,keys=read.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'];
 assert(keys.includes('EXECUTION_GLOBAL'));assert.equal(keys.filter((k:string)=>k==='EXECUTION_GLOBAL').length,1);
 assert(!keys.some((k:string)=>k==='*'||k.startsWith('EXECUTION_GLOBAL#')));
});
test('adaptive controller permission uses the base ARN and requires the exact numeric version',()=>{
 const rows=policies().launch.Statement.filter(s=>s.Sid==='InspectAndStartPinnedController');
 assert.deepEqual(rows,[{
  Sid:'InspectAndStartPinnedController',Effect:'Allow',
  Action:['states:DescribeStateMachine','states:StartExecution'],
  Resource:`arn:aws:states:us-east-1:${a}:stateMachine:adaptive-rho-dev-adaptive-controller`,
  Condition:{
   StringEquals:{'aws:RequestedRegion':'us-east-1'},
   'ForAnyValue:StringEquals':{'states:StateMachineQualifier':['17']},
   Null:{'states:StateMachineQualifier':'false'},
  },
 }]);
});
for(const [name,arn] of Object.entries({
 unqualified:input.controllerWorkflowArn.slice(0,-3),
 alias:input.controllerWorkflowArn.replace(/:17$/,':PROD'),
 foreignWorkflow:input.controllerWorkflowArn.replace('adaptive-controller','adaptive-other'),
 foreignAccount:input.controllerWorkflowArn.replace(a,'111111111111'),
 wrongRegion:input.controllerWorkflowArn.replace('us-east-1','us-west-2'),
 zeroVersion:input.controllerWorkflowArn.replace(/:17$/,':0'),
 newline:input.controllerWorkflowArn+'\n',
})){
 test(`adaptive controller policy refuses ${name}`,()=>{
  assert.throws(()=>adaptiveOperationalIam({...structuredClone(input),controllerWorkflowArn:arn}),/invalid pinned adaptive controller ARN/);
 });
}
test('launch admits only the exact campaign transaction with an enclosing-operation fence',()=>{
 const statement=policies().launch.Statement.find(s=>s.Sid==='AdmitBoundAdaptiveChildTransaction')!,
  keys=statement.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'];
 assert.deepEqual(statement.Action,['dynamodb:PutItem','dynamodb:UpdateItem']);
 assert.equal(statement.Condition.StringEquals['dynamodb:EnclosingOperation'],'TransactWriteItems');
 assert.equal(statement.Condition.StringEquals['aws:RequestedRegion'],'us-east-1');
 assert.equal(statement.Condition.Null['dynamodb:LeadingKeys'],'false');
 assert.deepEqual(keys,[`SCIENTIFIC_CAMPAIGN#${profile.parentCampaign}`,`ADAPTIVE_CAMPAIGN#${profile.adaptiveCampaign}`,
  `ADMISSION#${profile.parentCampaign}`,`ADMISSION#${profile.adaptiveCampaign}`,'MONTH#2026-09']);
 assert(!keys.some((k:string)=>k.includes('*')||k.includes('v2-other')));
});
test('transaction grant does not alter standalone write statements',()=>{
 const launch=policies().launch.Statement,register=launch.find(s=>s.Sid==='RegisterAndArmOneAdaptiveChild')!,
  reserve=launch.find(s=>s.Sid==='ReserveApprovedMonth')!,transaction=launch.find(s=>s.Sid==='AdmitBoundAdaptiveChildTransaction')!;
 assert.equal(register.Condition.StringEquals['dynamodb:EnclosingOperation'],undefined);
 assert.equal(reserve.Condition.StringEquals['dynamodb:EnclosingOperation'],undefined);
 assert(!register.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'].includes('MONTH#2026-09'));
 assert.deepEqual(reserve.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'],['MONTH#2026-09']);
 for(const foreign of ['SCIENTIFIC_CAMPAIGN#v2-other','ADAPTIVE_CAMPAIGN#adaptive-other','ADMISSION#v2-other','MONTH#2099-01'])
  assert(!transaction.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'].includes(foreign));
});
test('adaptive result collection needs no bucket listing permission',()=>{
 const p=policies();
 assert(!p.controller.Statement.some(s=>s.Action.includes('s3:ListBucket')));
 const read=p.controller.Statement.find(s=>s.Sid==='ReadBoundAdaptiveObjects')!;
 assert(read.Action.includes('s3:GetObjectVersion'));
});
test('completion transaction permits only the bound parent, child and parent admission keys',()=>{
 const all=policies(),completion=all.completion.Statement;
 assert.deepEqual(completion.filter(s=>s.Sid==='CompleteBoundAdaptivePairTransaction'),[{
  Sid:'CompleteBoundAdaptivePairTransaction',Effect:'Allow',Action:['dynamodb:PutItem'],
  Resource:'arn:aws:dynamodb:us-east-1:'+a+':table/adaptive-rho-dev-control-metadata',
  Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1','dynamodb:EnclosingOperation':'TransactWriteItems'},
   Null:{'dynamodb:LeadingKeys':'false'},
   'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':['SCIENTIFIC_CAMPAIGN#'+profile.parentCampaign,'ADAPTIVE_CAMPAIGN#'+profile.adaptiveCampaign,'ADMISSION#'+profile.parentCampaign]}},
 }]);
 const standalone=completion.find(s=>s.Sid==='WriteParentCompletionOnly')!;
 assert.deepEqual(standalone.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'],['SCIENTIFIC_CAMPAIGN#'+profile.parentCampaign]);
 assert.equal(standalone.Condition.StringEquals['dynamodb:EnclosingOperation'],undefined);
});
test('start/tag/pass/stop scopes bind one task revision, campaign, cluster and roles',()=>{
 const d=policies().controller.Statement,get=(sid:string)=>d.find(s=>s.Sid===sid)!;
 assert.equal(get('StartPinnedAdaptiveTask').Resource,profile.runtime.taskDefinition);
 assert.equal(get('StartPinnedAdaptiveTask').Condition.StringEquals['aws:RequestTag/AdaptiveCampaignId'],profile.adaptiveCampaign);
 assert.equal(get('TagOnlyNewAdaptiveTask').Condition.StringEquals['ecs:CreateAction'],'RunTask');
 assert.equal(get('StopOwnAdaptiveTasks').Condition.StringEquals['aws:ResourceTag/AdaptiveCampaignId'],profile.adaptiveCampaign);
 assert.deepEqual(get('PassOnlyAdaptiveTaskRoles').Resource,[profile.runtime.taskRole,profile.runtime.executionRole]);
 assert.equal(get('PassOnlyAdaptiveTaskRoles').Condition.StringEquals['iam:PassedToService'],'ecs-tasks.amazonaws.com');
 assert.equal(get('ReadTaskDefinition').Resource,'*');assert.equal(get('DiscoverClusterTasks').Condition.StringEquals['ecs:cluster'],profile.runtime.cluster);
});
test('only documented non-resource-scoped operations use global resource',()=>{
 const p=policies(),global=[];for(const role of ['controller','gateway','completion','launch','worker','watchdogAdditional'] as const)
  for(const s of p[role].Statement)if(s.Resource==='*')global.push(...s.Action);
 assert.deepEqual(global.sort(),['ecs:DescribeTaskDefinition','ecs:ListTasks','states:SendTaskSuccess'].sort());
 assert.equal(p.launch.Statement.find(s=>s.Sid==='ReadPinnedLaunchCapsule')!.Condition.StringEquals['s3:VersionId'],'SYNTHETIC');
 assert.equal(p.launchAuthorized,false);
});
for(const kind of ['month','hash','workflow','capsule','campaign'])test('IAM draft refuses '+kind,()=>{
 const i=structuredClone(input);if(kind==='month')i.month='2026-13';if(kind==='hash')i.configurationHash='*';
 if(kind==='workflow')i.controllerWorkflowArn=i.controllerWorkflowArn.replace(/:17$/,':*');
 if(kind==='capsule')i.launchReference=i.launchReference.replace(i.profile.parentCampaign,'v2-other');
 if(kind==='campaign')i.profile.adaptiveCampaign='*';assert.throws(()=>adaptiveOperationalIam(i));
});
