/** Scoped upstream IAM phase: no activation or direct IAM mutation API.
 * All writes remain CFN transactions after exact template/two-view review.
 * Published plan task ARNs stay pinned even if CFN retains a new revision. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,type ReleaseTransactionPlan} from '../../lib/adaptive-release-transaction.js';
import {patchScientificUpstreamPoliciesV2} from '../../lib/scientific-upstream-cutover-v2.js';
import {scientificUpstreamStages,parseScientificUpstreamProfileV2,type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2} from '../../lib/scientific-upstream-registry-v2.js';
import {parseLaunchPlanV2} from '../../lib/scientific-launch-plan-v2.js';
import {inspectUpstreamFunctionV2,inspectUpstreamWorkflowV2} from '../../lib/scientific-upstream-deployment-v2.js';
import {upstreamIamDependentEffects,reviewUpstreamIamRelease} from '../../lib/scientific-upstream-iam-release-review.js';
import {upstreamFunctionProof,upstreamWorkflowProof} from './scientific-upstream-release-ports.js';
import {inspectReleaseIamDocuments,resolveReleaseIamValue} from './adaptive-release-iam-readback.js';
import {createAdaptiveCfnReleasePorts,type ReleaseInventory,type ReleaseCfnDependencies,type ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

export interface UpstreamIamReleaseInput {
  account:string;before:any;other:any;beforeInventory:ReleaseInventory;otherInventory:ReleaseInventory;
  original:any;originalHash:string;profile:ScientificUpstreamProfileV2;binding:ScientificUpstreamBindingV2;planRaw:string;
  /** Snapshots for every scientific immutable version; full task readbacks for
   * four upstream stages. These must be real readbacks before live approval. */
  retained:Record<string,any>;tasks:Record<string,any>;
}
type Dependencies=Pick<ReleaseCfnDependencies,'call'|'now'|'permissions'|'save'>;
const kinds=['Validator','Finalizer','Controller','Observer','Dispatcher'],flows=['ScientificV2FinalizerCompanion','ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'],title=(s:string)=>s[0].toUpperCase()+s.slice(1);
export function sameScientificTaskRevision(v:any){
  const n=structuredClone(v);assert.equal(n.taskDefinition?.status,'ACTIVE');
  for(const k of ['taskDefinitionArn','revision','registeredAt','registeredBy'])delete n.taskDefinition[k];
  if(n.tags)n.tags.sort((a:any,b:any)=>a.key.localeCompare(b.key));return n;
}
export function composeUpstreamIamRelease(raw:UpstreamIamReleaseInput){
  const input=structuredClone(raw),b=input.before,p=input.profile;assert.match(input.account,/^\d{12}$/);assert.equal(input.account.length,12);
  assert.equal(p.account,input.account);parseScientificUpstreamProfileV2(JSON.stringify(p),releaseHash(p));
  assert.equal(contentHash(Buffer.from(input.planRaw)),p.plan.sha256);assert.equal(Buffer.byteLength(input.planRaw),p.plan.bytes);
  const plan=parseLaunchPlanV2(Buffer.from(input.planRaw));assert.equal(JSON.stringify(plan),input.planRaw);
  const projection=patchScientificUpstreamPoliciesV2(b,releaseHash(b),input.original,input.originalHash,p,input.binding,plan),dependent=upstreamIamDependentEffects(b,projection.modified),
    effects={added:projection.added,modified:projection.modified,removed:projection.removed,...dependent};
  const retainedIds=Object.keys(b.Resources).filter(id=>id.startsWith('ScientificV2')&&['AWS::Lambda::Version','AWS::StepFunctions::StateMachineVersion'].includes(b.Resources[id].Type)).sort();
  assert.deepEqual(Object.keys(input.retained).sort(),retainedIds);
  for(const id of retainedIds){const v=input.retained[id],arn=input.beforeInventory[id]?.physicalId;assert(arn);
    if(b.Resources[id].Type==='AWS::Lambda::Version'){assert.equal(v.Configuration?.FunctionArn,arn);assert.equal(v.Configuration.State,'Active');input.retained[id]=upstreamFunctionProof(v);}
    else {assert.equal(v.stateMachineArn,arn);assert.equal(v.status,'ACTIVE');upstreamWorkflowProof(v);}}
  const byArn=(arn:string)=>{const id=retainedIds.find(k=>input.beforeInventory[k].physicalId===arn);assert(id,'unobserved qualified predecessor');return input.retained[id];};
  const expected={Validator:p.validator.functionArn,Finalizer:p.completion.finalizerArn,Controller:input.binding.launch.controllerArn,
    Observer:input.binding.launch.observerPlan.functionArn,Dispatcher:input.binding.dispatcher.dispatcherArn};
  for(const kind of kinds)inspectUpstreamFunctionV2(b,kind,byArn(expected[kind as keyof typeof expected]),{ReservedConcurrentExecutions:0});
  for(const [id,arn] of [[flows[0],p.completion.companionVersionArn],[flows[1],input.binding.launch.observerPlan.workflowVersionArn],[flows[2],input.binding.launch.workflowArn]]){
    assert.equal(input.beforeInventory[id+'Version'].physicalId,arn);inspectUpstreamWorkflowV2(b,id,arn,byArn(arn),input.account);}
  const taskIds=scientificUpstreamStages.map(s=>'ScientificV2'+title(s)+'Task');assert.deepEqual(Object.keys(input.tasks).sort(),taskIds.slice().sort());
  for(const stage of scientificUpstreamStages){const id='ScientificV2'+title(stage)+'Task',v=input.tasks[id],task=v?.taskDefinition,prop=b.Resources[id].Properties;
    assert.equal(task?.taskDefinitionArn,input.beforeInventory[id].physicalId);assert.equal(plan.stages[stage].taskDefinition,task.taskDefinitionArn);
    assert.equal(task.status,'ACTIVE');assert.equal(task.family,prop.Family);assert.equal(String(task.cpu),prop.Cpu);assert.equal(String(task.memory),prop.Memory);
    assert.equal(task.networkMode,prop.NetworkMode);assert.deepEqual(task.runtimePlatform,{cpuArchitecture:prop.RuntimePlatform.CpuArchitecture,operatingSystemFamily:prop.RuntimePlatform.OperatingSystemFamily});
    for(const [key,source] of [['taskRoleArn','TaskRoleArn'],['executionRoleArn','ExecutionRoleArn']])assert.equal(task[key],resolveReleaseIamValue(prop[source],b,input.beforeInventory,input.account));
    assert.equal(task.containerDefinitions.length,1);assert.equal(task.containerDefinitions[0].image,prop.ContainerDefinitions[0].Image);
    assert.equal(task.containerDefinitions[0].image,`${input.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${plan.stages[stage].imageDigest}`);}
  const iamIds=[...projection.modified,'ScientificV2ControllerRole'];
  return {input,projection,effects,retainedIds,taskIds,iamIds,expected,inputHash:releaseHash(input),baselineHash:releaseHash(b),templateHash:releaseHash(projection.template),reviewedEffectsHash:releaseHash(effects)};
}
export function createUpstreamIamReleasePorts(plan:ReleaseTransactionPlan,raw:UpstreamIamReleaseInput,d:Dependencies){
  const c=composeUpstreamIamRelease(raw),{input,projection}=c;assert.equal(plan.phase,'upstream-iam');assert.equal(plan.inputHash,c.inputHash);
  async function objects(call:ReleaseAwsCall){const p=input.profile.plan,r=await call('s3:get-object',{Bucket:`adaptive-rho-dev-artifacts-${input.account}-us-east-1`,
    ExpectedBucketOwner:input.account,Key:p.key,VersionId:p.version,ChecksumMode:'ENABLED'});
    assert.equal(r.VersionId,p.version);assert.equal(r.ContentLength,p.bytes);assert.equal(r.ServerSideEncryption,'AES256');
    assert.equal(contentHash(Buffer.from(r.Body)),p.sha256);assert.equal(Buffer.from(r.Body).toString('utf8'),input.planRaw);}
  async function retained(call:ReleaseAwsCall){const out:Record<string,any>={};
    for(const id of c.retainedIds){const arn=input.beforeInventory[id].physicalId,v=input.retained[id];
      if(input.before.Resources[id].Type==='AWS::Lambda::Version'){
        const actual=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:arn}));assert.deepEqual(actual,upstreamFunctionProof(v),'retained Lambda drift');out[id]=actual;
      }else {const actual=upstreamWorkflowProof(await call('stepfunctions:describe-state-machine',{stateMachineArn:arn}));assert.deepEqual(actual,upstreamWorkflowProof(v),'retained workflow drift');out[id]=actual;}}
    for(const id of c.taskIds){const v=await call('ecs:describe-task-definition',{taskDefinition:input.beforeInventory[id].physicalId,include:['TAGS']});
      assert.deepEqual(v,input.tasks[id],'retained task drift');assert.equal(v.taskDefinition.status,'ACTIVE');out[id]=v;}
    return out;
  }
  async function inert(call:ReleaseAwsCall){
    for(const kind of kinds){const p=input.before.Resources['ScientificV2'+kind+'Function'].Properties;
      assert.equal((await call('lambda:get-function-concurrency',{FunctionName:p.FunctionName})).ReservedConcurrentExecutions,0);
      const latest=upstreamFunctionProof(await call('lambda:get-function',{FunctionName:p.FunctionName})),arn=c.expected[kind as keyof typeof c.expected],
        id=c.retainedIds.find(k=>input.beforeInventory[k].physicalId===arn)!;
      const normalize=(v:any)=>{const n=structuredClone(v);for(const k of ['Version','FunctionArn','RevisionId','LastModified','Description'])delete n.Configuration[k];return n;};
      assert.equal(latest.Configuration.Version,'$LATEST');assert.equal(latest.Configuration.FunctionArn,arn.replace(/:\d+$/,''));assert.equal(latest.Configuration.Description,p.Description??'');
      assert.deepEqual(normalize(latest),normalize(input.retained[id]),'equivalent function update changed configuration');}
    for(const role of ['controller','gateway','watchdog','completion'])assert.equal((await call('lambda:get-function-concurrency',{FunctionName:'adaptive-rho-dev-adaptive-'+role})).ReservedConcurrentExecutions,0);
    const alias=await call('lambda:get-alias',{FunctionName:'adaptive-rho-dev-adaptive-gateway',Name:'worker-ingress'});
    assert.equal(alias.FunctionVersion,input.beforeInventory.AdaptiveGatewayFoundationVersion.physicalId.split(':').at(-1));assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length);
  }
  async function workflows(inventory:ReleaseInventory,call:ReleaseAwsCall){const out:Record<string,any>={};
    for(const id of flows){const arn=inventory[id+'Version'].physicalId,base=inventory[id].physicalId,actual=await call('stepfunctions:describe-state-machine',{stateMachineArn:arn}),
      latest=await call('stepfunctions:describe-state-machine',{stateMachineArn:base});
      assert.equal(arn.replace(/:\d+$/,''),base);inspectUpstreamWorkflowV2(input.before,id,arn,actual,input.account);
      const normalize=(v:any)=>{const n=upstreamWorkflowProof(v);return {...n,stateMachineArn:'SAME_BASE',revisionId:'EQUIVALENT_REVISION'};};
      assert.deepEqual(normalize(actual),normalize(input.retained[id+'Version']),'dependent workflow configuration drift');
      assert.equal(latest.stateMachineArn,base);assert.deepEqual({...upstreamWorkflowProof(latest),stateMachineArn:arn},upstreamWorkflowProof(actual));out[id]=actual;
    }return out;
  }
  return createAdaptiveCfnReleasePorts({account:input.account,plan,before:input.before,other:input.other,after:projection.template,beforeInventory:input.beforeInventory,
    otherInventory:input.otherInventory,input,effects:c.effects},{...d,
    review:(s,x,t)=>{reviewUpstreamIamRelease(input.before,projection,c.effects,s,x,t);},
    async inspectResources(inventory,call){await objects(call);await inert(call);await retained(call);await workflows(inventory,call);
      await inspectReleaseIamDocuments(input.before,inventory,input.account,c.iamIds,call);},
    async readback(inventory,call){await objects(call);await inert(call);const old=await retained(call),qualified:Record<string,any>={
      iam:await inspectReleaseIamDocuments(projection.template,inventory,input.account,c.iamIds,call),workflows:await workflows(inventory,call),tasks:{},publishedPlanStillUsesRetainedTasks:true};
      for(const id of c.taskIds){const actual=await call('ecs:describe-task-definition',{taskDefinition:inventory[id].physicalId,include:['TAGS']});
        assert.equal(actual.taskDefinition?.taskDefinitionArn,inventory[id].physicalId);
        assert.match(inventory[id].physicalId,new RegExp(`^arn:aws:ecs:us-east-1:${input.account}:task-definition/${input.tasks[id].taskDefinition.family}:[1-9][0-9]*$`));
        assert.equal(actual.taskDefinition.revision,Number(inventory[id].physicalId.split(':').at(-1)));
        assert.deepEqual(sameScientificTaskRevision(actual),sameScientificTaskRevision(input.tasks[id]),'dependent task parameters changed');qualified.tasks[id]=actual;}
      return {qualified,retained:old};
    },
  });
}
