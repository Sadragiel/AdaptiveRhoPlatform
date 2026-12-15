import {contentHash} from './cloud-worker-contract.js';

const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const digest=(s:string)=>/^sha256:[a-f0-9]{64}$/.test(s)&&s.length===71;
const tags=[{Key:'Project',Value:'AdaptiveRhoPlatform'},{Key:'Environment',Value:'dev'},
 {Key:'BudgetScope',Value:'AdaptiveRhoPlatform-dev'},{Key:'CostCenter',Value:'DissertationResearch'},{Key:'ManagedBy',Value:'AWS-CDK'}];
const get=(id:string,attr='Arn')=>({'Fn::GetAtt':[id,attr]}),ref=(id:string)=>({Ref:id});
const retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'};
export const adaptiveFoundationIds=Object.freeze([
 'AdaptiveGatewayRole','AdaptiveGatewayLog','AdaptiveGatewayFunction','AdaptiveGatewayFoundationVersion',
 'AdaptiveGatewayAlias','AdaptiveGatewayUrl','AdaptiveWorkerRole','AdaptiveTaskExecutionRole','AdaptiveWorkerLog','AdaptiveWorkerTask',
]);
export interface AdaptiveFoundationImages {host:string;worker:string}
/** First, INERT provisioning phase. AWS creates the worker RoleId, URL domain
 * and task revision. No guessed identities, callbacks, campaign, budget or date.
 * Subsequent binding must use actual readback, not these unresolved references.
 * Reserved concurrency0 + absent registry configuration + worker role with NO
 * permissions prevent this phase from becoming an operational ingress. */
export function adaptiveFoundationResources(account:string,images:AdaptiveFoundationImages){
 if(account.length!==12||!/^\d{12}$/.test(account)||Object.keys(images).sort().join('|')!=='host|worker'||
  !digest(images.host)||!digest(images.worker))throw Error('unverified foundation identity/images');
 const repo=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers`,r:Record<string,any>={},
  region={StringEquals:{'aws:RequestedRegion':'us-east-1'}},
  logs=(name:string)=>`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/adaptive-${name}:log-stream:*`,
  trust=(service:string)=>({Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'sts:AssumeRole',Principal:{Service:service},
   ...(service==='ecs-tasks.amazonaws.com'?{Condition:{StringEquals:{'aws:SourceAccount':account},ArnLike:{'aws:SourceArn':`arn:aws:ecs:us-east-1:${account}:*`}}}:{})}]}),
  role=(name:string,service:string,statements:any[])=>({Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-adaptive-'+name,
   AssumeRolePolicyDocument:trust(service),Tags:tags,...(statements.length?{Policies:[{PolicyName:'AdaptiveFoundationOnly',PolicyDocument:{Version:'2012-10-17',Statement:statements}}]}:{})}}),
  log=(name:string)=>({Type:'AWS::Logs::LogGroup',...retain,Properties:{LogGroupName:'/adaptive-rho/dev/adaptive-'+name,RetentionInDays:7,Tags:tags}});
 r.AdaptiveGatewayRole=role('gateway','lambda.amazonaws.com',[
  {Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],Resource:logs('gateway'),Condition:region}]);
 r.AdaptiveGatewayLog=log('gateway');
 r.AdaptiveGatewayFunction={Type:'AWS::Lambda::Function',Properties:{FunctionName:'adaptive-rho-dev-adaptive-gateway',
  PackageType:'Image',Code:{ImageUri:repo+'@'+images.host},Architectures:['x86_64'],Role:get('AdaptiveGatewayRole'),
  ImageConfig:{EntryPoint:['/usr/local/bin/python3.12','-m','awslambdaric'],Command:['adaptive_rho.adaptive_host_ric.registered_gateway_handler'],WorkingDirectory:'/app'},
  MemorySize:512,Timeout:15,EphemeralStorage:{Size:512},ReservedConcurrentExecutions:0,
  LoggingConfig:{LogGroup:ref('AdaptiveGatewayLog')},Tags:tags}};
 r.AdaptiveGatewayFoundationVersion={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref('AdaptiveGatewayFunction'),Description:'Inert foundation: no registry binding; concurrency zero'}};
 r.AdaptiveGatewayAlias={Type:'AWS::Lambda::Alias',Properties:{Name:'worker-ingress',FunctionName:ref('AdaptiveGatewayFunction'),FunctionVersion:get('AdaptiveGatewayFoundationVersion','Version')}};
 r.AdaptiveGatewayUrl={Type:'AWS::Lambda::Url',DependsOn:'AdaptiveGatewayAlias',Properties:{AuthType:'AWS_IAM',InvokeMode:'BUFFERED',
  TargetFunctionArn:get('AdaptiveGatewayFunction'),Qualifier:'worker-ingress'}};
 r.AdaptiveWorkerRole=role('worker','ecs-tasks.amazonaws.com',[]);
 r.AdaptiveTaskExecutionRole=role('task-execution','ecs-tasks.amazonaws.com',[
  {Effect:'Allow',Action:['ecr:GetAuthorizationToken'],Resource:'*',Condition:region},
  {Effect:'Allow',Action:['ecr:BatchCheckLayerAvailability','ecr:GetDownloadUrlForLayer','ecr:BatchGetImage'],Resource:`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`,Condition:region},
  {Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],Resource:logs('worker'),Condition:region}]);
 r.AdaptiveWorkerLog=log('worker');
 r.AdaptiveWorkerTask={Type:'AWS::ECS::TaskDefinition',...retain,Properties:{Family:'adaptive-rho-dev-adaptive-execution',Cpu:'1024',Memory:'2048',
  NetworkMode:'awsvpc',RequiresCompatibilities:['FARGATE'],RuntimePlatform:{CpuArchitecture:'X86_64',OperatingSystemFamily:'LINUX'},
  TaskRoleArn:get('AdaptiveWorkerRole'),ExecutionRoleArn:get('AdaptiveTaskExecutionRole'),Volumes:[{Name:'adaptive-scratch'}],Tags:tags,
  ContainerDefinitions:[{Name:'worker',Essential:true,Image:repo+'@'+images.worker,Command:['--adaptive-worker'],User:'65532:65532',ReadonlyRootFilesystem:true,
   MountPoints:[{SourceVolume:'adaptive-scratch',ContainerPath:'/tmp',ReadOnly:false}],LinuxParameters:{Capabilities:{Drop:['ALL']},InitProcessEnabled:true},
   StopTimeout:30,Environment:[{Name:'ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL',Value:get('AdaptiveGatewayUrl','FunctionUrl')}],
   LogConfiguration:{LogDriver:'awslogs',Options:{'awslogs-group':ref('AdaptiveWorkerLog'),'awslogs-region':'us-east-1','awslogs-stream-prefix':'worker',mode:'non-blocking','max-buffer-size':'1m'}}}]}};
 if(JSON.stringify(Object.keys(r))!==JSON.stringify(adaptiveFoundationIds))throw Error('foundation inventory drift');
 return r;
}

/** Pure add-only patch, exact live baseline hash required. Neither the old
 * watchdog nor the scientific parent, role documents or outputs are changed. */
export function patchAdaptiveFoundation(baseline:any,baselineHash:string,account:string,images:AdaptiveFoundationImages){
 if(hash(baseline)!==baselineHash||!baseline.Resources)throw Error('unreviewed adaptive foundation baseline');
 const b=baseline.Resources;
 if(b.ExecutionCluster?.Properties?.ClusterName!=='adaptive-rho-dev-execution'||
  b.WorkerRepository?.Properties?.RepositoryName!=='adaptive-rho-dev-workers'||
  b.Watchdog5D8A444B?.Properties?.FunctionName!=='adaptive-rho-dev-execution-watchdog'||
  b.WatchdogScheduleC50FCB48?.Properties?.Name!=='adaptive-rho-dev-execution-watchdog-tick')throw Error('unexpected dev baseline');
 const r=adaptiveFoundationResources(account,images),next=structuredClone(baseline);
 const names=new Set(Object.values(b).flatMap((v:any)=>Object.values(v.Properties??{}).filter(x=>typeof x==='string')));
 for(const[id,value]of Object.entries(r)){
  if(Object.hasOwn(b,id)||['FunctionName','RoleName','LogGroupName','Family'].some(key=>value.Properties[key]&&names.has(value.Properties[key])))throw Error('adaptive foundation resource already exists');
  next.Resources[id]=value;
 }
 return {template:next,added:[...adaptiveFoundationIds],modified:[],removed:[],
  permissionsForWorker:false,operationalIngress:false,watchdogChanged:false,launchAuthorized:false};
}

/** ECR resource policy proposal: append ONE exact function reader, preserve
 * every existing statement. This is an IAM change requiring explicit approval.
 * No Resource field in ECR repository policies. No task/deployment authority. */
export function adaptiveGatewayImagePolicy(baseline:any,baselineHash:string,account:string){
 if(hash(baseline)!==baselineHash||baseline?.Version!=='2012-10-17'||!Array.isArray(baseline.Statement)||
  account.length!==12||!/^\d{12}$/.test(account))throw Error('unreviewed repository policy');
 const sid='OnlyAdaptiveGatewayImageRetrieval';
 if(baseline.Statement.some((s:any)=>s.Sid===sid))throw Error('repository statement already exists');
 return {...structuredClone(baseline),Statement:[...structuredClone(baseline.Statement),{Sid:sid,Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},
  Action:['ecr:BatchGetImage','ecr:GetDownloadUrlForLayer'],Condition:{ArnLike:{'aws:SourceArn':[
   `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway`,
   `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:*`]}}}]};
}

/** Read-only post-deploy gate. Does NOT authorize activation or infer that
 * absence of active tasks is atomic. All inputs must come from fresh AWS reads.
 * In particular, Version is observed, never assumed to be1. */
export function inspectAdaptiveFoundationReadback(account:string,images:AdaptiveFoundationImages,snapshot:{
 gateway:any;version:any;concurrency:any;alias:any;url:any;workerRole:any;workerInlinePolicies:string[];workerAttachedPolicies:string[];task:any;
}){
 adaptiveFoundationResources(account,images);
 const s=snapshot,fn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway`,
  gateway=s.gateway.Configuration,version=s.version.Configuration,v=version?.Version,
  image=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@`,t=s.task;
 if(typeof v!=='string'||!(/^[1-9][0-9]{0,8}$/).test(v)||/[\r\n]/.test(v)||
  gateway?.FunctionArn!==fn||gateway.Version!=='$LATEST'||version.FunctionArn!==fn+':'+v||
  s.gateway.Code?.ResolvedImageUri!==image+images.host||s.version.Code?.ResolvedImageUri!==image+images.host||
  s.concurrency?.ReservedConcurrentExecutions!==0||s.alias?.AliasArn!==fn+':worker-ingress'||s.alias.FunctionVersion!==v||
  (s.alias.RoutingConfig?.AdditionalVersionWeights&&Object.keys(s.alias.RoutingConfig.AdditionalVersionWeights).length))throw Error('foundation Lambda readback mismatch');
 for(const config of [gateway,version]){
  if(config.PackageType!=='Image'||config.State!=='Active'||config.LastUpdateStatus!=='Successful'||
   JSON.stringify(config.Architectures)!=='["x86_64"]'||config.MemorySize!==512||config.Timeout!==15||
   config.Role!==`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-gateway`||Object.keys(config.Environment?.Variables??{}).length)
   throw Error('foundation gateway is not inert/pinned');
  const imageConfig=config.ImageConfigResponse?.ImageConfig;
  if(config.ImageConfigResponse?.Error||JSON.stringify(imageConfig?.EntryPoint)!=='["/usr/local/bin/python3.12","-m","awslambdaric"]'||
   JSON.stringify(imageConfig?.Command)!=='["adaptive_rho.adaptive_host_ric.registered_gateway_handler"]'||imageConfig?.WorkingDirectory!=='/app')
   throw Error('foundation gateway entrypoint differs');
 }
 const u=s.url;
 if(u?.FunctionArn!==fn+':worker-ingress'||u.AuthType!=='AWS_IAM'||(u.InvokeMode??'BUFFERED')!=='BUFFERED'||
  typeof u.FunctionUrl!=='string'||!/^https:\/\/[a-z0-9]{1,64}\.lambda-url\.us-east-1\.on\.aws\/$/.test(u.FunctionUrl)||/[\r\n]/.test(u.FunctionUrl))throw Error('foundation URL readback mismatch');
 const w=s.workerRole;
 if(w?.Arn!==`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`||
  typeof w.RoleId!=='string'||!/^AROA[A-Z0-9]{17}$/.test(w.RoleId)||w.RoleId.length!==21||
  s.workerInlinePolicies.length||s.workerAttachedPolicies.length)throw Error('foundation task role already has permissions or changed identity');
 if(!t||typeof t.taskDefinitionArn!=='string'||!new RegExp(`^arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:[1-9][0-9]*$`).test(t.taskDefinitionArn)||
  /[\r\n]/.test(t.taskDefinitionArn)||t.status!=='ACTIVE'||t.family!=='adaptive-rho-dev-adaptive-execution'||t.cpu!=='1024'||t.memory!=='2048'||
  t.networkMode!=='awsvpc'||JSON.stringify(t.requiresCompatibilities)!=='["FARGATE"]'||t.runtimePlatform?.cpuArchitecture!=='X86_64'||t.runtimePlatform?.operatingSystemFamily!=='LINUX'||
  t.taskRoleArn!==w.Arn||t.executionRoleArn!==`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`||t.containerDefinitions?.length!==1)throw Error('foundation task definition readback mismatch');
 const c=t.containerDefinitions[0];
 if(c.name!=='worker'||c.image!==image+images.worker||JSON.stringify(c.command)!=='["--adaptive-worker"]'||c.user!=='65532:65532'||!c.readonlyRootFilesystem||c.stopTimeout!==30||
  JSON.stringify(c.environment)!==JSON.stringify([{name:'ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL',value:u.FunctionUrl}]))throw Error('foundation worker configuration mismatch');
 return {schemaVersion:'14B.adaptive-foundation-readback.1',gatewayFoundationVersion:v,urlDomain:new URL(u.FunctionUrl).hostname,
  workerRoleId:w.RoleId,taskDefinition:t.taskDefinitionArn,operationalIngress:false,launchAuthorized:false};
}
