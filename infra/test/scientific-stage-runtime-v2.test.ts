import {test} from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {runScientificStageRuntimeV2} from '../lib/scientific-stage-runtime-v2.js';
function fixture(){
 const a='000000000000',hash='sha256:'+'a'.repeat(64),bytes=Buffer.from('{}'),effects:string[]=[];
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:'v2-runtime',configuration_hash:hash,dependencies:[],task_token:'private-fixture'});
 const p:any={campaignId:'v2-runtime',configurationHash:hash,stage:'generation',attempt:'g0',executionArn:`arn:aws:states:us-east-1:${a}:execution:adaptive-rho-dev-scientific-v2:test`,launchToken:'11111111-1111-4111-8111-111111111111',
 dispatch:{version:'14B.scientific-dispatch.2',cluster:`arn:aws:ecs:us-east-1:${a}:cluster/adaptive-rho-dev-execution`,task_definition:`arn:aws:ecs:us-east-1:${a}:task-definition/adaptive-rho-dev-scientific-generation:1`,image_digest:hash,code_revision:'b'.repeat(40),deadline:200,
 settings:{key:`jobs/v2/generation/v2-runtime/${hash.slice(7)}/settings/${contentHash(bytes).slice(7)}`,sha256:contentHash(bytes),version_id:'v1',bytes:2}}};
 const config={region:async()=> 'us-east-1',maxAttempts:async()=>1};let corrupt=false;
 const clients:any={ddb:{config},s3:{config,send:async(c:any)=>{effects.push('s3');assert.equal(c.input.VersionId,'v1');return {VersionId:'v1',ContentLength:2,Body:Readable.from([corrupt?Buffer.from('[]'):bytes])};}},
 ecs:{config,send:async(c:any)=>{effects.push(c.constructor.name);return {};}}};
 const store:any={inspectWorkflow:async()=>{effects.push('workflow');},reserveInputs:async()=>{effects.push('reserve');return {created:true};},
 bindDispatch:async(_b:any,_s:any,_a:any,_d:any,read:any)=>{effects.push('bind');await read(p.dispatch.settings.key,'v1');},
 inspectDispatch:async()=>{effects.push('dispatch');return {dispatch:p.dispatch,digest:hash};}};
 const health=async()=>{effects.push('health');};
 const success=()=>{
  const taskArn=p.dispatch.cluster.replace(':cluster/',':task/')+'/'+ 'f'.repeat(32);
  const owner={id:p.attempt,stage:p.stage,taskArn:null,stopped:false};
  const snapshot={registration:{configurationHash:hash},state:{deadline:300,cancelled:false,attempts:[owner]}};
  Object.assign(store,{claimLaunch:async()=>{effects.push('claim');return {dispatchDigest:hash,launchToken:p.launchToken};},inspect:async()=>snapshot,
   inspectLaunch:async()=>({dispatch:p.dispatch,dispatchDigest:hash,launchToken:p.launchToken,snapshot,owner}),attach:async()=>{effects.push('attach');}});
  let tags:any;
  clients.ecs.send=async(c:any)=>{effects.push(c.constructor.name);
   if(c.constructor.name==='DescribeTaskDefinitionCommand')return {taskDefinition:{taskDefinitionArn:p.dispatch.task_definition,status:'ACTIVE',cpu:'1024',memory:'2048',family:'adaptive-rho-dev-scientific-generation',revision:1,networkMode:'awsvpc',requiresCompatibilities:['FARGATE'],runtimePlatform:{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'},
    taskRoleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-scientific-generation-v2`,executionRoleArn:`arn:aws:iam::${a}:role/adaptive-rho-dev-scientific-image-pull-v2`,volumes:[{name:'scientific-scratch'}],containerDefinitions:[{name:'worker',essential:true,readonlyRootFilesystem:true,user:'65532:65532',image:`${a}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${hash}`,command:['--scientific-v2'],mountPoints:[{sourceVolume:'scientific-scratch',containerPath:'/tmp',readOnly:false}],stopTimeout:30,linuxParameters:{capabilities:{drop:['ALL']},initProcessEnabled:true},logConfiguration:{logDriver:'awslogs',options:{'awslogs-group':'/adaptive-rho/dev/scientific-v2/generation','awslogs-region':'us-east-1','awslogs-stream-prefix':'worker',mode:'non-blocking','max-buffer-size':'1m'}}}]}};
   if(c.constructor.name==='RunTaskCommand'){tags=c.input.tags;assert(!JSON.stringify(c.input).includes('private-fixture'));return {tasks:[{taskArn}]};}
   return {tasks:[{taskArn,clusterArn:p.dispatch.cluster,taskDefinitionArn:p.dispatch.task_definition,startedBy:p.launchToken,tags}]};
  };return taskArn;
 };
 return {clients,effects,store,success,corrupt:()=>{corrupt=true;},run:()=>runScientificStageRuntimeV2(clients,body,p,{subnet:'subnet-12345678',securityGroup:'sg-12345678',capacityProvider:'FARGATE'},new AbortController().signal,()=>100,{store,health})};
}
test('concrete adapters read pinned settings, bind store, and enter real launch validation',async()=>{
 const f=fixture();await assert.rejects(f.run(),/task definition unavailable/);
 assert.deepEqual(f.effects,['workflow','health','s3','reserve','bind','s3','workflow','dispatch','DescribeTaskDefinitionCommand']);
});
test('corrupt S3 settings refuse before campaign reservation',async()=>{
 const f=fixture();f.corrupt();await assert.rejects(f.run(),/integrity/);assert.deepEqual(f.effects,['workflow','health','s3']);
});
test('wrong region or automatic retry refuses before adapter side effects',async()=>{
 for(const key of ['region','maxAttempts']){const f=fixture();f.clients.ecs.config={...f.clients.ecs.config,[key]:async()=>key==='region'?'eu-central-1':3};
 await assert.rejects(f.run(),/bounded regional/);assert.deepEqual(f.effects,[]);}
});
test('composed real adapters reach one mocked ECS submission and independently attach it',async()=>{
 const f=fixture(),taskArn=f.success();assert.deepEqual(await f.run(),{taskArn});
 assert.equal(f.effects.filter(x=>x==='RunTaskCommand').length,1);
 assert.deepEqual(f.effects.slice(-3),['RunTaskCommand','DescribeTasksCommand','attach']);
 assert(f.effects.indexOf('bind')<f.effects.indexOf('claim'));
});
