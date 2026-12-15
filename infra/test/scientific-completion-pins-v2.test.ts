import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scientificCompletionPinsV2} from '../lib/scientific-completion-pins-v2.js';
import {parseObserverHostPinsV2,type ObserverHostPinsV2} from '../lib/scientific-observer-host-v2.js';
import {scientificObservationPoliciesV2} from '../lib/scientific-observation-policies-v2.js';
import {createScientificCompletionRuntimeV2} from '../lib/scientific-completion-runtime-v2.js';
import {createObserverResolverV2} from '../lib/scientific-observer-resolver-v2.js';
import {allocateValidatorBudgetV2} from '../lib/scientific-validator-budget-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const account='000000000000',hash='sha256:'+'a'.repeat(64);
const completion={finalizerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:3`,
 companionVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:2`};
const observer:ObserverHostPinsV2={account,campaignId:'v2-new',configurationHash:hash,scopeHash:hash,pin:{functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator:2`,codeHash:hash},completion,
 observerPlan:{memoryMiB:256,timeoutSeconds:30,billedInitAllowanceSeconds:30,rateId:'SYNTHETIC',rateValidUntil:3000,microUsdPerGiBSecond:20,microUsdPerRequest:1,microUsdPerTransition:25,
  functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-observer:2`,workflowVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-observer:2`},availableMicroUsd:200000};
test('legacy pins unchanged; explicit new numeric pins are immutable and used by IAM/runtime',()=>{
 assert(scientificCompletionPinsV2(account).finalizerArn.endsWith(':2'));
 assert.deepEqual(scientificCompletionPinsV2(account,completion),completion);
 assert.deepEqual(parseObserverHostPinsV2(JSON.stringify(observer)),observer);
 const policy=scientificObservationPoliciesV2({dispatcherArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:4`,observer});
 const start=policy.observer.Statement.find(s=>s.Action.includes('states:StartExecution'))!;
 assert.equal(start.Resource,completion.companionVersionArn.slice(0,-2));
 assert.deepEqual(start.Condition['ForAnyValue:StringEquals']['states:StateMachineQualifier'],['2']);
 const runtime=createScientificCompletionRuntimeV2({account,campaignId:'v2-new',configurationHash:hash,grantHash:hash,...completion,
  executionArn:`arn:aws:states:us-east-1:${account}:execution:parent:run`,parentDeadline:900,campaignDeadline:1000},()=>100);
 runtime.close();
});
test('both explicit pins required; aliases, wrong services/regions/accounts and version1 envelope are rejected',()=>{
 for(const invalid of [null,{}, {finalizerArn:completion.finalizerArn}, {...completion,extra:true},
  {...completion,finalizerArn:completion.finalizerArn.replace(/:3$/,':1')},
  ...['$LATEST','latest','0','03','-1','*',''].map(q=>({...completion,finalizerArn:completion.finalizerArn.replace(/:3$/,':'+q)})),
  {...completion,companionVersionArn:completion.companionVersionArn.replace(account,'111111111111')},
  {...completion,companionVersionArn:completion.companionVersionArn.replace('us-east-1','eu-west-1')},
  {...completion,companionVersionArn:completion.companionVersionArn.replace('finalizer-companion','launch')}]){
  assert.throws(()=>scientificCompletionPinsV2(account,invalid as any));
  assert.throws(()=>parseObserverHostPinsV2(JSON.stringify({...observer,completion:invalid})));
 }
});
test('resolver rejects invalid deployment completion pins before any AWS lookup',()=>{
 let calls=0;const client:any={send:()=>{calls++;throw Error('network');}};
 assert.throws(()=>createObserverResolverV2(client,{} as any,{...observer,completion:{...completion,companionVersionArn:'unqualified'}}));
 assert.equal(calls,0);
});
test('new completion pins flow through actual timing and funded-grant verification; old grant is refused',async()=>{
 const candidate=JSON.parse(readFileSync(resolve(__dirname,'../../artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'generation',experiment_id:observer.campaignId,configuration_hash:hash,dependencies:[],task_token:'synthetic-token'});
 const executionArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:new-run`;
 const timing={campaignId:observer.campaignId,configurationHash:hash,executionArn,stage:'generation',bodyHash:contentHash(Buffer.from(body)),enteredAt:100,parentDeadline:1000,campaignDeadline:2000};
 const canonical=JSON.stringify(timing),snapshot:any={registration:{campaignId:observer.campaignId,configurationHash:hash,envelope:candidate.envelope},state:{cancelled:false,deadline:2000},revision:1,digest:hash,canonical:'synthetic-state'};
 const plan={...candidate.validator,functionArn:observer.pin.functionArn,codeHash:hash,scopeHash:hash,rateValidUntil:3000,
  finalizer:{...candidate.validator.finalizer,functionArn:completion.finalizerArn}};
 const allocation=allocateValidatorBudgetV2(plan,candidate.envelope.overheadMicroUsd,2000);
 const grant:any={funded:true,cancelled:false,slots:6,configuration_hash:hash,deadline:2000,plan,allocation,
  grant_hash:contentHash(Buffer.from(JSON.stringify([observer.campaignId,hash,allocation.planHash])))};
 const client:any={config:{maxAttempts:async()=>1,region:async()=>'us-east-1'},send:async(c:any)=>({Item:c.input.Key.sk==='VALIDATOR_GRANT'?grant:{version:'14B.observer-stage-timing.1',canonical,digest:contentHash(Buffer.from(canonical))}})};
 const store:any={inspect:async()=>structuredClone(snapshot),inspectWorkflow:async(id:string,h:string,arn:string)=>{assert.equal(id,observer.campaignId);assert.equal(h,hash);assert.equal(arn,executionArn);}};
 const resolvePins=createObserverResolverV2(client,store,observer,()=>200),request:any={body,stage:'generation',executionArn,parentDeadline:1000,campaignDeadline:2000};
 const result=await resolvePins(request,new AbortController().signal);
 assert.equal(result.finalizerArn,completion.finalizerArn);assert.equal(result.companionVersionArn,completion.companionVersionArn);
 assert.equal(result.grantHash,grant.grant_hash);
 grant.plan.finalizer.functionArn=completion.finalizerArn.replace(/:3$/,':2');
 await assert.rejects(resolvePins(request,new AbortController().signal),/inactive or mismatched/);
});
