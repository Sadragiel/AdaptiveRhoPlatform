import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {finalizerReadPortV2,finalizerObservePortV2} from '../lib/scientific-finalizer-transports-v2.js';
import {scientificWorkKeyV2} from '../lib/scientific-work-contract-v2.js';
import {createScientificFinalizerRuntimeV2} from '../lib/scientific-finalizer-runtime-v2.js';
const scope={account:'000000000000',campaignId:'v2-transport',configurationHash:'sha256:'+'a'.repeat(64)};
const key=scientificWorkKeyV2(scope.campaignId,scope.configurationHash,'generation')+'/manifest.json';
const readConfig={maxAttempts:async()=>2,region:async()=>'us-east-1'};
const mutationConfig={maxAttempts:async()=>1,region:async()=>'us-east-1'};
const signal=()=>new AbortController().signal;

test('runtime constructs without AWS calls and rejects unqualified or foreign pins',()=>{
 const cfg={...scope,grantHash:scope.configurationHash,scopeHash:scope.configurationHash,
  functionArn:'arn:aws:lambda:us-east-1:000000000000:function:finalizer:1',
  pin:{functionArn:'arn:aws:lambda:us-east-1:000000000000:function:validator:1',codeHash:scope.configurationHash}};
 const runtime=createScientificFinalizerRuntimeV2(cfg);runtime.close();
 assert.throws(()=>createScientificFinalizerRuntimeV2({...cfg,functionArn:cfg.functionArn.slice(0,-2)}));
 assert.throws(()=>createScientificFinalizerRuntimeV2({...cfg,pin:{...cfg.pin,functionArn:cfg.functionArn}}));
 assert.throws(()=>createScientificFinalizerRuntimeV2({...cfg,account:'111111111111'}));
});

test('versioned reader pins owner, key and version and closes stream',async()=>{
 const stream=Readable.from([Buffer.from('abc')]);
 const client:any={config:readConfig,send:async(c:any)=>{assert.equal(c.input.ExpectedBucketOwner,scope.account);
  assert.equal(c.input.VersionId,'version');assert.equal(c.input.Key,key);
  return {$metadata:{httpStatusCode:200},VersionId:'version',ContentLength:3,Body:stream};}};
 assert.equal(Buffer.from(await finalizerReadPortV2(client,scope,signal())(key,'version')).toString(),'abc');
 assert.ok(stream.destroyed);
});

test('reader rejects unversioned, foreign, oversized, truncated and wrong-version content',async()=>{
 let calls=0,response:any;const client:any={config:readConfig,send:async()=>{calls++;return response;}};
 const read=finalizerReadPortV2(client,scope,signal());
 for(const [k,v] of [[key,'null'],[key.replace('v2-transport','v2-other'),'version'],[key+'/../file','version']])await assert.rejects(read(k,v));
 assert.equal(calls,0);
 for(const patch of [{VersionId:'other'},{ContentLength:262145},{ContentLength:4},{ContentLength:2},{$metadata:{httpStatusCode:206}}]){
  const stream=Readable.from([Buffer.from('abc')]);response={$metadata:{httpStatusCode:200},VersionId:'version',ContentLength:3,Body:stream,...patch};
  await assert.rejects(read(key,'version'));assert.ok(stream.destroyed);
 }
 for(const attempts of [1,3])await assert.rejects(finalizerReadPortV2(
  {config:{...readConfig,maxAttempts:async()=>attempts},send:async()=>{throw new Error('must not call');}} as any,
  scope,signal())(key,'version'));
});

test('observer requires exact cluster/task and unambiguous stopped worker',async()=>{
 const cluster=`arn:aws:ecs:us-east-1:${scope.account}:cluster/adaptive-rho-dev-execution`;
 const arn=`arn:aws:ecs:us-east-1:${scope.account}:task/adaptive-rho-dev-execution/${'a'.repeat(32)}`;
 const task={taskArn:arn,clusterArn:cluster,lastStatus:'STOPPED',containers:[{name:'worker',lastStatus:'STOPPED',exitCode:0}]};
 let response:any={tasks:[task]};const client:any={config:mutationConfig,send:async(c:any)=>{assert.deepEqual(c.input,{cluster,tasks:[arn]});return response;}};
 const observe=finalizerObservePortV2(client,scope.account);
 assert.deepEqual(await observe(arn,signal()),{taskArn:arn,lastStatus:'STOPPED',exitCode:0});
 for(const patch of [{tasks:[]},{tasks:[{...task,clusterArn:'foreign'}]},{tasks:[{...task,containers:[]}]},
  {failures:[{reason:'MISSING'}]}, {tasks:[{...task,lastStatus:'RUNNING'}]}]){
  response={tasks:[task],...patch};await assert.rejects(observe(arn,signal()));}
 await assert.rejects(observe(arn.replace('dev-execution','other'),signal()));
});
