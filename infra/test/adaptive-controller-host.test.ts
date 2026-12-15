import test from 'node:test';
import assert from 'node:assert/strict';
import {boundAdaptiveController,adaptiveControllerCredentials} from '../lib/adaptive-controller-host.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
async function setup(){
 const f=await controllerFixture();let begins=0,completes=0,canonical:string|undefined,operations=0;
 f.state.Cancelled=true;
 const sessions:any={inspect:async()=>({canonical:JSON.stringify(f.state),initialDigest:f.scope.initialSessionHash}),
  fundingStatus:async()=>({funded:true,cancelled:false,launchEnabled:true,deadline:2000}),apply:async()=>{operations++;throw Error('unexpected mutation');}};
 const journal:any={begin:async()=>{begins++;return canonical?{status:'replayed',canonical}:{status:'claimed'};},complete:async(_k:any,c:string)=>{completes++;canonical=c;}};
 const run=boundAdaptiveController(f.scope,f.scopeHash,{sessions,tasks:{} as any,inbox:{} as any,collect:async()=>{},inputForPlan:async()=>f.f.d.input},journal,()=>1000000);
 return {...f,run,journal,counts:()=>({begins,completes,operations})};
}
const signal=new AbortController().signal;
test('host persists halted result; duplicate only replays, never repeats work',async()=>{
 const f=await setup(),a=await f.run(f.event,f.context,signal),b=await f.run(f.event,f.context,signal);
 assert.equal(a.status,'halted');assert.equal(a.estimatedCostMicroUsd,110);assert.equal(a.replayed,false);assert.equal(b.replayed,true);
 assert.deepEqual(f.counts(),{begins:2,completes:1,operations:0});
});
for(const [label,change]of Object.entries<(e:any,c:any)=>void>({extra:e=>e.cost=0,sequence:e=>e.sequence=8,execution:e=>e.executionArn+='other',
 caller:(_e,c)=>c.invokedFunctionArn+='other',version:(_e,c)=>c.functionVersion='$LATEST',owner:(_e,c)=>c.awsRequestId='event-owner'}))
 test('host rejects '+label+' before journal claim',async()=>{const f=await setup();change(f.event,f.context);await assert.rejects(f.run(f.event,f.context,signal));assert.equal(f.counts().begins,0);});
test('journal AccessDenied cannot become success or a controller retry',async()=>{
 const f=await setup();f.journal.begin=async()=>{throw Object.assign(Error('denied'),{name:'AccessDenied'});};
 await assert.rejects(f.run(f.event,f.context,signal),{name:'AccessDenied'});assert.equal(f.counts().completes,0);
});
test('controller uses only its own versioned Lambda temporary credentials',()=>{
 const env={AWS_REGION:'us-east-1',AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-controller',AWS_LAMBDA_FUNCTION_VERSION:'1',
  AWS_ACCESS_KEY_ID:'SYNTHETIC',AWS_SECRET_ACCESS_KEY:'synthetic',AWS_SESSION_TOKEN:'synthetic'};
 assert.equal(adaptiveControllerCredentials(env,'1').accessKeyId,'SYNTHETIC');
 for(const change of [{AWS_PROFILE:'operator'},{AWS_SESSION_TOKEN:''},{AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-gateway'}])assert.throws(()=>adaptiveControllerCredentials({...env,...change},'1'));
});
