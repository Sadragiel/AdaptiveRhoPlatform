import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveLambdaCredentials,parseAdaptiveGatewayScope,boundAdaptiveGateway} from '../lib/adaptive-gateway-host.js';
import {authFixture} from './fixtures/adaptive-auth.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
async function fixture(){const f=await authFixture();return {f,s:{schemaVersion:'14B.adaptive-gateway-scope.1',campaign:f.f.d.campaign,grantHash:'sha256:'+'a'.repeat(64),
 identity:f.config,maximumSamples:16,progressIntervalMilliseconds:1000}};}
const parse=(s:any)=>{const raw=Buffer.from(JSON.stringify(s));return parseAdaptiveGatewayScope(raw,contentHash(raw));};
test('gateway scope fixes campaign, role, alias, version and sampling envelope',async()=>{const {s}=await fixture();assert.deepEqual(parse(s),s);});
for(const [label,change]of Object.entries<(s:any)=>void>({wildcard:s=>s.campaign='*',unknown:s=>s.table='other',version:s=>s.identity.functionVersion='$LATEST',
 newlineVersion:s=>s.identity.functionVersion='1\n',
 role:s=>s.identity.roleId='AROA'+'a'.repeat(17),alias:s=>s.identity.functionAliasArn+='other',domain:s=>s.identity.urlDomain='evil.example',
 samples:s=>s.maximumSamples=129,interval:s=>s.progressIntervalMilliseconds=99,runtime:s=>s.identity.runtime.taskSeconds=601}))
 test('gateway rejects '+label+' before client creation',async()=>{const {s}=await fixture();change(s);assert.throws(()=>parse(s));});
test('wrong scope bytes and foreign campaign cannot perform data operations',async()=>{
 const {s,f}=await fixture();assert.throws(()=>parseAdaptiveGatewayScope(Buffer.from(JSON.stringify(s)),'sha256:'+'0'.repeat(64)));
 const gateway=boundAdaptiveGateway(parse(s),{} as any);const event={...f.event,body:JSON.stringify({...JSON.parse(f.event.body),campaign:'foreign'})};
 await assert.rejects(gateway(event,f.context,new AbortController().signal),/foreign/);
});

test('bound host completes authenticated bootstrap and is immune to scope retargeting',async()=>{
 const {s,f:x}=await fixture(),d=x.f.d,hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),plan={CampaignId:d.campaign};
 d.planHash=hash(plan);x.event.body=JSON.stringify({...JSON.parse(x.event.body),dispatchHash:hash(d)});
 const state={SchemaVersion:'14B.adaptive-session.2',Cancelled:false,Campaign:{Boundary:{Plan:plan,Pending:null,Stopped:false},Closures:[],
  Starts:[{Token:d.token,Fence:d.fence,TaskStopped:false,Outcome:0,PlanHash:d.planHash}]},Tasks:[{Token:d.token,Fence:d.fence,TaskId:x.f.expectation.taskId}]};
 let claims=0;
 const gateway=boundAdaptiveGateway(parse(s),{sessions:{inspect:async()=>({canonical:JSON.stringify(state)} as any),
  inspectEffect:async()=>({canonical:JSON.stringify(d),digest:hash(d),createdAt:990}),
  fundingStatus:async()=>({funded:true,cancelled:false,launchEnabled:true,runtimeHash:hash(d.runtime),deadline:2000})},
  describe:async()=>({taskArn:x.f.expectation.taskId,clusterArn:d.runtime.cluster,taskDefinitionArn:d.runtime.taskDefinition,startedBy:d.token,
   lastStatus:'RUNNING',createdAt:new Date(990001),cpu:'1024',memory:'2048',launchType:'FARGATE',containers:[{name:'worker',imageDigest:d.runtime.imageDigest}],
   tags:Object.entries({AdaptiveCampaignId:d.campaign,AdaptiveAttemptId:d.token,AdaptivePlanHash:d.planHash,AdaptiveDispatchHash:hash(d),AdaptiveEpochId:d.epochId,AdaptiveConfigurationHash:d.configurationHash}).map(([key,value])=>({key,value}))}),
  inbox:{claim:async()=>{claims++;return '{}';},append:async()=>{throw Error('unexpected append');},guard:async()=>{}}},()=>1000001);
 await gateway(x.event,x.context,new AbortController().signal);assert.equal(claims,1);
 const mutable=parse(s),protectedGateway=boundAdaptiveGateway(mutable,{} as any);
 mutable.campaign='foreign';mutable.identity.functionVersion='2';
 await assert.rejects(protectedGateway({...x.event,body:JSON.stringify({...JSON.parse(x.event.body),campaign:'foreign'})},x.context,new AbortController().signal),/foreign/);
});
test('only Lambda-provided temporary credentials; no profile or alternative region/version',()=>{
 const env={AWS_REGION:'us-east-1',AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-gateway',AWS_LAMBDA_FUNCTION_VERSION:'1',
  AWS_ACCESS_KEY_ID:'SYNTHETIC_KEY',AWS_SECRET_ACCESS_KEY:'synthetic-secret',AWS_SESSION_TOKEN:'synthetic-session'};
 assert.equal(adaptiveLambdaCredentials(env,'1').accessKeyId,'SYNTHETIC_KEY');
 for(const change of [{AWS_PROFILE:'operator'},{AWS_REGION:'eu-central-1'},{AWS_LAMBDA_FUNCTION_VERSION:'$LATEST'},{AWS_SESSION_TOKEN:''},{AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/other'}])
  assert.throws(()=>adaptiveLambdaCredentials({...env,...change},'1'));
});
