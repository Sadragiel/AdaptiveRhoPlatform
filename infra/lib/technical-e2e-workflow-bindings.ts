import assert from 'node:assert/strict';
import type {AdaptiveRegistryProfile} from './adaptive-registered-hosts.js';
import type {QualifiedAdaptiveHosts} from './research-fast-path-adaptive-binding.js';

type State = {Type?: string; Resource?: string; Parameters?: {FunctionName?: string}; Arguments?: {FunctionName?: string; InvocationType?: string}; Output?: unknown};
type Definition = {States: Record<string, State>};

export interface TechnicalE2eWorkflowPins {
 gate: string;
 dispatcher: string;
 launch: string;
 completion: string;
 scientificController: string;
 scientificObserver: string;
 scientificFinalizer: string;
 adaptiveController: string;
 maximumTicks: number;
}

/** Check every Task in the five reviewed state machines against the independent
 * role/capsule pins. A newly introduced Task requires an explicit contract. */
export function reviewTechnicalE2eWorkflowCalls(
 workflows: {parent: Definition; observer: Definition; launch: Definition; companion: Definition; adaptive: Definition},
 pins: TechnicalE2eWorkflowPins,
) {
 const invoke='arn:aws:states:::lambda:invoke', callback=invoke+'.waitForTaskToken';
 assert(Number.isSafeInteger(pins.maximumTicks)&&pins.maximumTicks>0&&pins.maximumTicks<=64,'invalid adaptive tick count');
 const upstream=['Generation','Evaluation','Training','Selection'];
 const parent: Record<string,{resource:string;target?:string}> = {
  Begin:{resource:invoke,target:pins.gate},Cancel:{resource:invoke,target:pins.gate},
  DispatchExecution:{resource:callback,target:pins.launch}, VerifyAdaptivePair:{resource:invoke,target:pins.completion},
 };
 const companion: Record<string,{resource:string;target?:string}> = {Invoke:{resource:invoke,target:pins.scientificFinalizer}};
 for(const stage of upstream){
  parent['Dispatch'+stage]={resource:callback,target:pins.dispatcher};
  parent['Verify'+stage]={resource:invoke,target:pins.gate};
 }
 for(const stage of [...upstream,'Execution','Reduction']){
  for(const phase of ['initial','resume'])
   companion['Reserve_'+stage.toLowerCase()+'_'+phase]={resource:'arn:aws:states:::aws-sdk:dynamodb:transactWriteItems'};
 }
 const adaptive: Record<string,{resource:string;target?:string}> = {CompleteAdaptive:{resource:invoke,target:pins.completion}};
 for(let i=0;i<pins.maximumTicks;i++) adaptive['Tick'+i]={resource:invoke,target:pins.adaptiveController};
 const expectation={
  parent, observer:{Observe:{resource:invoke,target:pins.scientificObserver}},
  launch:Object.fromEntries(['LaunchFirst','LaunchSecond','Collect'].map(name=>[name,{resource:invoke,target:pins.scientificController}])),
  companion,adaptive,
 };
 const edges=[];
 for(const [name,states] of Object.entries(expectation)){
  const workflow=name as keyof typeof workflows;
  const tasks=Object.fromEntries(Object.entries(workflows[workflow].States).filter(([,state])=>state.Type==='Task'));
  assert.deepEqual(Object.keys(tasks).sort(),Object.keys(states).sort(),`${workflow} task inventory drift`);
  for(const [state,{resource,target}] of Object.entries(states)){
   const actual=tasks[state],label=`${workflow}.${state}`;
   assert.equal(actual.Resource,resource,`${label} service integration drift`);
   if(target){
    const functionName=actual.Arguments?.FunctionName??actual.Parameters?.FunctionName;
    assert.equal(typeof functionName,'string',`${label} function target missing`);
    const arns=functionName!.match(/arn:aws:lambda:[^":\s]+:[0-9]{12}:function:[A-Za-z0-9_-]+(?::[A-Za-z0-9_$-]+)?/g);
    assert.deepEqual(arns,[target],`${label} function version drift`);
    if(actual.Arguments){
     assert.equal(actual.Arguments.InvocationType,'RequestResponse',`${label} request transport drift`);
     const version=target.split(':').at(-1);
     assert(typeof actual.Output==='string',`${label} response expression missing`);
     const versions=[...actual.Output.matchAll(/\$states\.result\.ExecutedVersion\s*=\s*"([0-9]+)"/g)].map(m=>m[1]);
     assert.deepEqual(versions,[version],`${label} response version drift`);
    }
   }
   edges.push({workflow,state,resource,...(target?{target}:{})});
  }
 }
 return edges;
}

/** Compare the deployed ingress and watchdog targets to the same capsule pins
 * consumed by the controller and worker. */
export function reviewAdaptiveTransportBindings(
 resources: any, profile: AdaptiveRegistryProfile, hosts: QualifiedAdaptiveHosts,
) {
 const account=profile.runtime.cluster.split(':')[4];
 const version=(arn:string,kind:string)=>{
  const result=new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${kind}:([1-9][0-9]*)$`).exec(arn);
  assert(result,`unqualified adaptive ${kind} target`);
  return result[1];
 };
 assert.equal(version(hosts.controller,'controller'),profile.controller.functionVersion);
 assert.equal(version(hosts.gateway,'gateway'),profile.gateway.functionVersion);
 assert.equal(version(hosts.watchdog,'watchdog'),profile.watchdog.functionVersion);
 version(hosts.completion,'completion');
 const gateway=resources.AdaptiveGatewayAlias?.Properties;
 assert.equal(gateway?.Name,'worker-ingress');
 assert.equal(gateway.FunctionVersion,profile.gateway.functionVersion,'gateway alias version drift');
 const url=resources.AdaptiveGatewayUrl?.Properties;
 assert.equal(url?.Qualifier,gateway.Name);
 assert.equal(url.AuthType,'AWS_IAM');
 const task=resources.AdaptiveWorkerTask?.Properties;
 assert.equal(task?.ContainerDefinitions.length,1);
 const worker=task.ContainerDefinitions[0];
 assert.equal(worker.Image,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${profile.runtime.imageDigest}`,'worker image drift');
 assert.deepEqual(worker.Environment.filter((v:any)=>v.Name==='ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL'),[
  {Name:'ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL',Value:{'Fn::GetAtt':['AdaptiveGatewayUrl','FunctionUrl']}},
 ],'worker gateway URL binding drift');
 const rule=resources.WatchdogScheduleC50FCB48?.Properties;
 assert.equal(rule?.Name,'adaptive-rho-dev-execution-watchdog-tick');
 assert.equal(rule.State,'ENABLED');
 assert.equal(rule.Targets.length,1);
 assert.equal(rule.Targets[0].Arn,hosts.watchdog,'scheduled watchdog version drift');
 assert.equal(rule.Targets[0].RetryPolicy?.MaximumRetryAttempts,0);
 const eventsPermission=resources.AdaptiveWatchdogSchedulePermission?.Properties;
 assert.equal(eventsPermission?.FunctionName,hosts.watchdog,'watchdog event permission drift');
 assert.equal(eventsPermission.Principal,'events.amazonaws.com');
 assert.equal(eventsPermission.SourceAccount,account);
 assert.equal(eventsPermission.SourceArn,`arn:aws:events:us-east-1:${account}:rule/${rule.Name}`);
 const asyncConfig=resources.AdaptiveWatchdogAsyncInvokeConfig?.Properties;
 assert.equal(asyncConfig?.Qualifier,profile.watchdog.functionVersion,'watchdog async version drift');
 assert.equal(asyncConfig.MaximumRetryAttempts,0);
 return {gateway:hosts.gateway,watchdog:hosts.watchdog,ruleName:rule.Name,gatewayAlias:gateway.Name,workerTaskDefinition:profile.runtime.taskDefinition};
}
