import assert from 'node:assert/strict';
import test from 'node:test';
import {readyTarget,interruptReadyOnce,readySpecHash,hasReadySigterm,ReadySnapshot} from '../scripts/support/ready-interruption-guard.js';
function fixture(){
 const scope={experimentId:'step14b-interrupt-ready-20260911',configurationHash:'sha256:74286b34fcfc0d530c802e42f69ee4bb666a88c7d59ca5fd3343ed2f51d7148b',
 envelopeHash:'b'.repeat(64),imageDigest:'sha256:67909c689d9a0b8e0329c51ea9495602925bb1da94aa27bd1dc0c1b5f8d02e0f',
 clusterArn:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',taskDefinitionArn:'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:6'};
 const task=scope.clusterArn.replace(':cluster/',':task/')+'/'+ 'd'.repeat(32),owner='11111111-1111-4111-8111-111111111111';
 const snapshot:ReadySnapshot={observedAt:1000,workflowStatus:'RUNNING',cancelled:false,totalStarts:2,maxStarts:3,maxConcurrent:2,deadline:1900,
 partition:0,partitionComplete:false,leaseExpires:1060,taskArn:task,taskDefinitionArn:scope.taskDefinitionArn,clusterArn:scope.clusterArn,
 taskStatus:'RUNNING',desiredStatus:'RUNNING',startedBy:owner,imageDigest:scope.imageDigest,launchToken:owner,slotTaskArn:task,
 slotEnvelopeHash:scope.envelopeHash,slotStopped:false,leaseOwner:owner,leaseFence:1,leaseStatus:'RUNNING',
 ready:{owner,fence:1,spec_sha256:readySpecHash,ready_at:990,window_end:1110},
 tags:Object.entries({ExperimentId:scope.experimentId,ConfigurationHash:scope.configurationHash,EnvelopeHash:scope.envelopeHash,LaunchToken:owner}).map(([key,value])=>({key,value}))};
 return {scope,snapshot};
}
test('ready target requires scoped task and fresh initial lease readiness',()=>{
 const {scope,snapshot:r}=fixture();assert.equal(readyTarget(scope,r,1000),r.taskArn);
 for(const patch of [{ready:undefined},{leaseFence:2},{leaseStatus:'COMPLETE'},{leaseExpires:1000},{ready:{...r.ready!,window_end:1015}},{ready:{...r.ready!,spec_sha256:'wrong'}}])
 assert.equal(readyTarget(scope,{...r,...patch},1000),undefined);
 for(const patch of [{taskArn:'foreign'},{tags:[]},{taskDefinitionArn:'foreign'},{observedAt:990},{maxStarts:4}])assert.throws(()=>readyTarget(scope,{...r,...patch},1000));
});
test('once-only intent and uncertain stop never cause repeated interruption',async()=>{
 const {scope,snapshot}=fixture();let claimed=false,stops=0;
 const ports={async inspect(){return snapshot;},async claim(){if(claimed)return false;claimed=true;return true;},async stop(){stops++;throw new Error('uncertain');}};
 await assert.rejects(interruptReadyOnce(scope,ports,()=>1000),/uncertain/);
 assert.equal(await interruptReadyOnce(scope,ports,()=>1000),'already-claimed');assert.equal(stops,1);
});
test('readiness expiring after claim cannot authorize stop',async()=>{
 const {scope,snapshot}=fixture();let n=0;
 const result=await interruptReadyOnce(scope,{async inspect(){return ++n===1?snapshot:{...snapshot,ready:{...snapshot.ready!,window_end:1010}};},
 async claim(){return true;},async stop(){assert.fail('stop forbidden');}},()=>1000);assert.equal(result,'inconclusive');
});
test('SIGTERM proof requires correct stream, spec and window, not generic cancellation',()=>{
 const {snapshot}=fixture(),stream=`worker/worker/${snapshot.taskArn.split('/').at(-1)}`;
 const event={timestamp:1002000,message:JSON.stringify({event:'interruption_sigterm_received',spec_sha256:readySpecHash})};
 const check=(events:any[],s=stream,ack=1003)=>hasReadySigterm(events,s,snapshot.taskArn,990,1110,1001,ack);
 assert.equal(check([event]),true);assert.equal(check([event],'other'),false);assert.equal(check([event],stream,1110),false);
 assert.equal(check([{...event,timestamp:1110000}]),false);assert.equal(check([{...event,message:'{"cancelled":true}'}]),false);
 assert.equal(check([{...event,message:'not-json'}]),false);
});
