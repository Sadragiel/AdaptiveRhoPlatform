import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {materializeAdaptiveWorkerRelease} from '../scripts/support/adaptive-runtime-materializer.js';
import {AdaptiveReleaseInputStore} from '../scripts/support/adaptive-release-input-store.js';
import {bindingFixture} from './fixtures/adaptive-binding-release.js';
import {releaseHash} from '../lib/adaptive-release-transaction.js';
function fixture(fault=''){
  const b=bindingFixture(false),calls:string[]=[];
  const directory=join(mkdtempSync(join(tmpdir(),'adaptive-materialize-')),'inputs');
  const options={account:b.account,newWorkerImage:'sha256:'+'a'.repeat(64),expectedExecutionHash:releaseHash(b.before),expectedControlHash:releaseHash(b.other),directory};
  let taskReads=0;
  const call=async(op:string,input:Record<string,unknown>)=>{
    calls.push(op);if(fault==='denied')throw Error('AccessDenied');
    const name=String(input.StackName),execution=name.endsWith('ExecutionPlane');
    const template=execution?b.before:b.other,inventory=execution?b.beforeInventory:b.otherInventory;
    if(op==='cloudformation:describe-stacks')return {Stacks:[{StackName:name,StackId:`arn:aws:cloudformation:us-east-1:${b.account}:stack/${name}/id`,StackStatus:'UPDATE_COMPLETE',RoleARN:`arn:aws:iam::${b.account}:role/cdk-hnb659fds-cfn-exec-role-${b.account}-us-east-1`}]};
    if(op==='cloudformation:get-template')return {TemplateBody:template};
    if(op==='cloudformation:list-stack-resources')return {StackResourceSummaries:Object.keys(template.Resources).map(id=>({LogicalResourceId:id,ResourceType:template.Resources[id].Type,PhysicalResourceId:inventory[id]?.physicalId??'fixture-'+id,ResourceStatus:'CREATE_COMPLETE'}))};
    assert.equal(op,'ecs:describe-task-definition');taskReads++;
    return {taskDefinition:{taskDefinitionArn:b.beforeInventory.AdaptiveWorkerTask.physicalId,status:'ACTIVE',containerDefinitions:[{image:b.before.Resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image}],...(fault==='task-drift'&&taskReads>1?{cpu:'changed'}:{})}};
  };
  return {b,options,call,calls};
}
test('actual-read materializer freezes redacted input and returns no authority',async()=>{
  const f=fixture(),r=await materializeAdaptiveWorkerRelease(f.options,f.call,()=>1000);
  assert.equal(r.permissionsVerified,false);assert.equal(r.mutationAuthorized,false);
  const saved=new AdaptiveReleaseInputStore(f.options.directory).load('worker-image',r.inputHash,f.options.account);
  assert.equal(saved.beforeInventory.AdaptiveWorkerTask.physicalId,f.b.beforeInventory.AdaptiveWorkerTask.physicalId);
  assert(!readFileSync(join(f.options.directory,readdirSync(f.options.directory)[0]),'utf8').includes(f.options.account));
  assert(f.calls.every(op=>op.startsWith('cloudformation:')||op==='ecs:describe-task-definition'));
});
for(const fault of ['denied','task-drift'])test('materializer refuses '+fault+' without frozen input',async()=>{
  const f=fixture(fault);await assert.rejects(materializeAdaptiveWorkerRelease(f.options,f.call,()=>1000));
  assert(!existsSync(f.options.directory));if(fault==='denied')assert.equal(f.calls.length,1);
});
