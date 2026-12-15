import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveFoundationResources,patchAdaptiveFoundation,adaptiveGatewayImagePolicy,adaptiveFoundationIds,inspectAdaptiveFoundationReadback} from '../lib/adaptive-foundation-template.js';
import {adaptiveDpIam} from '../lib/adaptive-dp-iam.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),account='000000000000',images={host:'sha256:'+'a'.repeat(64),worker:'sha256:'+'b'.repeat(64)};
const base=()=>({Resources:{ExecutionCluster:{Properties:{ClusterName:'adaptive-rho-dev-execution'}},WorkerRepository:{Properties:{RepositoryName:'adaptive-rho-dev-workers'}},
 Watchdog5D8A444B:{Properties:{FunctionName:'adaptive-rho-dev-execution-watchdog'}},WatchdogScheduleC50FCB48:{Properties:{Name:'adaptive-rho-dev-execution-watchdog-tick',Targets:[{Arn:'unchanged'}]}},
 Existing:{Type:'AWS::IAM::Role',Properties:{RoleName:'existing',Policies:[{keep:'unchanged'}]}}},Outputs:{Existing:{Value:'unchanged'}}});
test('foundation is exactly ten add-only resources; all existing bytes and outputs remain unchanged',()=>{
 const b=base(),original=JSON.stringify(b),p=patchAdaptiveFoundation(b,hash(b),account,images);
 assert.equal(JSON.stringify(b),original);assert.deepEqual(p.added,adaptiveFoundationIds);assert.equal(p.added.length,10);
 for(const[id,r]of Object.entries(b.Resources))assert.deepEqual(p.template.Resources[id],r);
 assert.deepEqual(p.template.Outputs,b.Outputs);assert.deepEqual(p.modified,[]);assert.deepEqual(p.removed,[]);assert.equal(p.launchAuthorized,false);
});
test('foundation cannot execute, poll, fund, invoke or read campaign state',()=>{
 const r=adaptiveFoundationResources(account,images),all=JSON.stringify(r);
 assert.equal(r.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions,0);
 assert.equal(r.AdaptiveGatewayFunction.Properties.Environment,undefined);
 assert.equal(r.AdaptiveWorkerRole.Properties.Policies,undefined);
 for(const action of ['RunTask','StartExecution','InvokeFunction','PutItem','GetItem','PutObject','GetObject','PassRole'])assert(!all.includes(':'+action));
 for(const x of Object.values(r))assert(!['AWS::Events::Rule','AWS::StepFunctions::StateMachine','AWS::ECS::Service','AWS::Lambda::Permission'].includes(x.Type));
});
test('URL is authenticated, nonstreaming, alias-bound, and has no public policy',()=>{
 const r=adaptiveFoundationResources(account,images);
 assert.deepEqual(r.AdaptiveGatewayUrl.Properties,{AuthType:'AWS_IAM',InvokeMode:'BUFFERED',TargetFunctionArn:{'Fn::GetAtt':['AdaptiveGatewayFunction','Arn']},Qualifier:'worker-ingress'});
 assert.equal(r.AdaptiveGatewayUrl.DependsOn,'AdaptiveGatewayAlias');
 assert.deepEqual(r.AdaptiveGatewayAlias.Properties.FunctionVersion,{'Fn::GetAtt':['AdaptiveGatewayFoundationVersion','Version']});
});
test('foundation dependency graph is acyclic with no fabricated role IDs, URL or revision numbers',()=>{
 const r=adaptiveFoundationResources(account,images),deps=new Map<string,Set<string>>();
 for(const[id,x]of Object.entries(r)){
  const d=new Set<string>();const visit=(v:any)=>{if(!v||typeof v!=='object')return;
   if(v.Ref&&r[v.Ref])d.add(v.Ref);if(v['Fn::GetAtt'])d.add(v['Fn::GetAtt'][0]);
   if(v.DependsOn){for(const n of [v.DependsOn].flat())d.add(n);}
   for(const y of Object.values(v))visit(y);};visit(x);deps.set(id,d);
 }
 const active=new Set<string>(),done=new Set<string>();const walk=(id:string)=>{assert(!active.has(id),'cycle');if(done.has(id))return;active.add(id);for(const n of deps.get(id)??[])walk(n);active.delete(id);done.add(id);};
 Object.keys(r).forEach(walk);assert.equal(done.size,10);
 const raw=JSON.stringify(r);assert(!raw.includes('AROA'));assert(!raw.includes('.lambda-url.'));assert(!raw.includes('task-definition/'));
});
test('task definition is retained, digest-pinned, readonly and bounded; no NAT, compute service or new bucket',()=>{
 const r=adaptiveFoundationResources(account,images),t=r.AdaptiveWorkerTask;
 assert.equal(t.DeletionPolicy,'Retain');assert.equal(t.UpdateReplacePolicy,'Retain');assert.equal(t.Properties.Cpu,'1024');assert.equal(t.Properties.Memory,'2048');
 const c=t.Properties.ContainerDefinitions[0];assert.equal(c.ReadonlyRootFilesystem,true);assert.equal(c.User,'65532:65532');assert.equal(c.StopTimeout,30);assert(c.Image.endsWith('@'+images.worker));
 assert.deepEqual(c.Command,['--adaptive-worker']);assert.equal(c.Environment.length,1);
 for(const x of Object.values(r))assert(!['AWS::EC2::NatGateway','AWS::S3::Bucket','AWS::ECS::Cluster','AWS::ECS::Service'].includes(x.Type));
});
test('wrong hash, drift or existing name/resource refuses foundation patch',()=>{
 const b=base();assert.throws(()=>patchAdaptiveFoundation(b,hash({}),account,images));
 b.Resources.WatchdogScheduleC50FCB48.Properties.Name='wrong';assert.throws(()=>patchAdaptiveFoundation(b,hash(b),account,images));
 for(const b of [base(),base()]){(b.Resources as any).Other={Properties:{RoleName:'adaptive-rho-dev-adaptive-worker'}};assert.throws(()=>patchAdaptiveFoundation(b,hash(b),account,images));}
 const added=patchAdaptiveFoundation(base(),hash(base()),account,images).template;assert.throws(()=>patchAdaptiveFoundation(added,hash(added),account,images));
});
test('account, image tags, index shortcuts and extra fields are not accepted as digest inputs',()=>{
 for(const bad of ['latest','000000000000\n','*'])assert.throws(()=>adaptiveFoundationResources(bad,images));
 for(const bad of ['latest',images.worker+'\n','sha256:x'])assert.throws(()=>adaptiveFoundationResources(account,{...images,worker:bad}));
 assert.throws(()=>adaptiveFoundationResources(account,{...images,extra:true} as any));
 // Platform-vs-index verification is intentionally an external publication gate,
 // not falsely inferred merely from sha256 syntax by this offline builder.
});
test('image repository proposal appends only one exact Lambda source and preserves old statements',()=>{
 const b={Version:'2012-10-17',Statement:[{Sid:'Old',Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'ecr:BatchGetImage',Condition:{keep:true}}]},copy=JSON.stringify(b);
 const p=adaptiveGatewayImagePolicy(b,hash(b),account);assert.equal(JSON.stringify(b),copy);assert.deepEqual(p.Statement[0],b.Statement[0]);assert.equal(p.Statement.length,2);
 const n:any=p.Statement[1];assert.equal(n.Resource,undefined);
 assert.deepEqual(n.Action,['ecr:BatchGetImage','ecr:GetDownloadUrlForLayer']);
 assert(n.Condition.ArnLike['aws:SourceArn'].every((s:string)=>s.includes(`:${account}:function:adaptive-rho-dev-adaptive-gateway`)));
 assert.throws(()=>adaptiveGatewayImagePolicy(p,hash(p),account));assert.throws(()=>adaptiveGatewayImagePolicy(b,hash({}),account));
});
test('adaptive DP IAM matches campaign-namespaced C# key and excludes foreign, legacy and other-code keys',()=>{
 const revision='a'.repeat(40),assembly='b'.repeat(64),p=adaptiveDpIam(account,'campaign-A',revision,assembly),pattern=p.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'][0];
 const matcher=new RegExp('^'+pattern.split('*').map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$'),tail=`as-hash-e1|context|curve|group|sha256:walk|dp-shared-14A.1|${revision}|${assembly}`;
 assert(matcher.test('adaptive-dp-14B.1|campaign-A|'+tail));
 for(const key of [tail,'adaptive-dp-14B.1|campaign-B|'+tail,'adaptive-dp-14B.1|campaign-A-extra|'+tail,'adaptive-dp-14B.1|campaign-A|'+tail+'changed'])assert(!matcher.test(key));
 assert.deepEqual(p.Action,['dynamodb:GetItem','dynamodb:PutItem']);assert.equal(p.Condition.Null['dynamodb:LeadingKeys'],'false');
 for(const campaign of ['','bad|x','bad*','bad?','bad\n','a'.repeat(129)])assert.throws(()=>adaptiveDpIam(account,campaign,revision,assembly));
});

function readback(){
 const fn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway`,image=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@`,url='https://example.lambda-url.us-east-1.on.aws/',
  configuration={FunctionArn:fn,Version:'$LATEST',PackageType:'Image',State:'Active',LastUpdateStatus:'Successful',Architectures:['x86_64'],MemorySize:512,Timeout:15,Role:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-gateway`,
   ImageConfigResponse:{ImageConfig:{EntryPoint:['/usr/local/bin/python3.12','-m','awslambdaric'],Command:['adaptive_rho.adaptive_host_ric.registered_gateway_handler'],WorkingDirectory:'/app'}}};
 return {gateway:{Configuration:configuration,Code:{ResolvedImageUri:image+images.host}},
  version:{Configuration:{...configuration,FunctionArn:fn+':73',Version:'73'},Code:{ResolvedImageUri:image+images.host}},
  concurrency:{ReservedConcurrentExecutions:0},alias:{AliasArn:fn+':worker-ingress',FunctionVersion:'73'},
  url:{FunctionArn:fn+':worker-ingress',FunctionUrl:url,AuthType:'AWS_IAM'},
  workerRole:{Arn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,RoleId:'AROA'+'A'.repeat(17)},workerInlinePolicies:[],workerAttachedPolicies:[],
  task:{taskDefinitionArn:`arn:aws:ecs:us-east-1:${account}:task-definition/adaptive-rho-dev-adaptive-execution:19`,status:'ACTIVE',family:'adaptive-rho-dev-adaptive-execution',cpu:'1024',memory:'2048',networkMode:'awsvpc',requiresCompatibilities:['FARGATE'],runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
   taskRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,executionRoleArn:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,
   containerDefinitions:[{name:'worker',image:image+images.worker,command:['--adaptive-worker'],user:'65532:65532',readonlyRootFilesystem:true,stopTimeout:30,
    environment:[{name:'ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL',value:url}]}]}};
}
test('post-deploy gate uses actual versions/revision/role ID/URL, not assumed numeric identifiers',()=>{
 const r=inspectAdaptiveFoundationReadback(account,images,readback());assert.equal(r.gatewayFoundationVersion,'73');assert(r.taskDefinition.endsWith(':19'));
 assert.equal(r.urlDomain,'example.lambda-url.us-east-1.on.aws');assert.equal(r.workerRoleId,'AROA'+'A'.repeat(17));assert.equal(r.launchAuthorized,false);
});
const mutations:Record<string,(v:any)=>void>={
 concurrency:v=>v.concurrency.ReservedConcurrentExecutions=1,
 publicUrl:v=>v.url.AuthType='NONE',
 alias:v=>v.alias.FunctionVersion='74',
 weightedAlias:v=>v.alias.RoutingConfig={AdditionalVersionWeights:{'74':0.1}},
 image:v=>v.version.Code.ResolvedImageUri+='changed',
 version:v=>v.version.Configuration.Version='$LATEST',
 env:v=>v.gateway.Configuration.Environment={Variables:{unexpected:'input'}},
 entrypoint:v=>v.version.Configuration.ImageConfigResponse.ImageConfig.Command=['unapproved.handler'],
 role:v=>v.workerRole.RoleId='invented',
 permissions:v=>v.workerInlinePolicies.push('unexpected'),
 task:v=>v.task.taskDefinitionArn+='changed',
 worker:v=>v.task.containerDefinitions[0].image+='changed',
 urlRegion:v=>v.url.FunctionUrl='https://example.lambda-url.eu-central-1.on.aws/',
};
for(const[name,change]of Object.entries(mutations))test('post-deploy gate refuses '+name,()=>{
 const r=readback();change(r);assert.throws(()=>inspectAdaptiveFoundationReadback(account,images,r));
});
