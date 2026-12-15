import test from 'node:test';
import assert from 'node:assert/strict';
import jsonata from 'jsonata';
import {finalizerCompanionDefinitionV2,prepareFinalizerCompanionInputV2} from '../lib/scientific-finalizer-companion-v2.js';
import {finalizerTransactionSdkV2} from '../lib/scientific-finalizer-transaction-sdk-v2.js';
import {encodeFinalizerRequestV2} from '../lib/scientific-finalizer-request-v2.js';
import {scientificStagesV2,scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
const h='sha256:'+'a'.repeat(64),scope={campaignId:'v2-companion',configurationHash:h,functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:2'};
function fixture(stage:any='generation',mode:any='initial'){
 // Work parser accepts dependency metadata; full semantic ancestry checked later.
 const i=scientificStagesV2.indexOf(stage);
 const refs=scientificStagesV2.slice(0,i).map(s=>({stage:s,experiment_id:scope.campaignId,configuration_hash:h,key:scientificWorkKeyV2(scope.campaignId,h,s)+'/manifest.json',version_id:'one',sha256:h}));
 const payload=encodeFinalizerRequestV2({schema_version:'2.0.0',stage,mode,body:JSON.stringify({schema_version:'2.0.0',task_class:stage,
 experiment_id:scope.campaignId,configuration_hash:h,dependencies:refs,task_token:'local-test-only'}),
 proposed:{stage,experiment_id:scope.campaignId,configuration_hash:h,key:scientificWorkKeyV2(scope.campaignId,h,stage)+'/manifest.json',version_id:'one',sha256:h},
 executionArn:'arn:aws:states:us-east-1:000000000000:execution:parent:run',validatorDeadline:180,deadline:210});
 return {payload,input:prepareFinalizerCompanionInputV2(scope,payload,h)};
}
async function evaluate(v:any,input:any):Promise<any>{
 if(typeof v==='string'&&v.startsWith('{%')){const e=jsonata(v.slice(2,-2).trim());e.assign('millis',()=>100000);return e.evaluate({}, {states:{input}});}
 if(Array.isArray(v))return Promise.all(v.map(x=>evaluate(x,input)));
 if(v&&typeof v==='object')return Object.fromEntries(await Promise.all(Object.entries(v).map(async([k,x])=>[k,await evaluate(x,input)])));
 return v;
}
test('all twelve branches reserve exact same SDK transaction as existing caller',async()=>{
 const d=finalizerCompanionDefinitionV2(scope);
 for(const stage of scientificStagesV2)for(const mode of ['initial','resume'] as const){
  const f=fixture(stage,mode),hits=[];
  for(const c of d.States.Check.Choices)if(await evaluate(c.Condition,f.input))hits.push(c.Next);
  assert.deepEqual(hits,[`Reserve_${stage}_${mode}`]);
  const state=d.States[hits[0]],actual=await evaluate(state.Arguments,f.input);
  // AWS SDK integration uses PascalCase Bool; direct DynamoDB SDK uses BOOL.
  const values=actual.TransactItems[0].ConditionCheck.ExpressionAttributeValues;
  assert.deepEqual(values[':yes'],{Bool:true});assert.deepEqual(values[':no'],{Bool:false});
  assert.ok(!JSON.stringify(actual).includes('"BOOL"'));
  values[':yes']={BOOL:values[':yes'].Bool};values[':no']={BOOL:values[':no'].Bool};
  assert.deepEqual(JSON.parse(JSON.stringify(actual)),finalizerTransactionSdkV2({...scope,stage,mode,grantHash:h,payload:f.payload,deadline:210},100));
  assert.equal(state.Next,'Invoke');assert.equal(state.Retry,undefined);
 }
});
test('invalid/expired inputs cannot reach reservation and definition contains no token or dynamic transaction route',async()=>{
 const d=finalizerCompanionDefinitionV2(scope),f=fixture();
 for(const patch of [{stage:'unknown'},{mode:'again'},{deadline:100},{deadline:221},{extra:true},{grantHash:'wrong'}]){
  const hits=await Promise.all(d.States.Check.Choices.map((c:any)=>evaluate(c.Condition,{...f.input,...patch})));
  assert.ok(!hits.some(Boolean));
 }
 assert.ok(!JSON.stringify(d).includes('local-test-only'));assert.equal(d.States.Invoke.Retry,undefined);
 assert.equal(d.States.Unconfirmed.Type,'Fail');assert.equal(d.TimeoutSeconds,210);
});
