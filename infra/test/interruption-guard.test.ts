import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleTarget, interruptOnce, InterruptScope, InterruptSnapshot } from '../scripts/support/interruption-guard.js';
function fixture() {
  const scope: InterruptScope = { experimentId: 'step14b-interrupt-local', configurationHash: `sha256:${'a'.repeat(64)}`,
    envelopeHash: 'b'.repeat(64), imageDigest: `sha256:${'c'.repeat(64)}`,
    clusterArn: 'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
    taskDefinitionArn: 'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:5' };
  const task = scope.clusterArn.replace(':cluster/', ':task/') + '/' + 'd'.repeat(32);
  const token = '11111111-2222-3333-4444-555555555555';
  const snapshot: InterruptSnapshot = { observedAt: 1000, workflowStatus: 'RUNNING', cancelled: false, totalStarts: 2,
    maxStarts: 3, maxConcurrent: 2, deadline: 1900, partition: 0, partitionComplete: false, leaseExpires: 1060,
    taskArn: task, taskDefinitionArn: scope.taskDefinitionArn, clusterArn: scope.clusterArn,
    taskStatus: 'RUNNING', desiredStatus: 'RUNNING', startedBy: token, imageDigest: scope.imageDigest,
    launchToken: token, slotTaskArn: task, slotEnvelopeHash: scope.envelopeHash, slotStopped: false,
    tags: Object.entries({ ExperimentId: scope.experimentId, ConfigurationHash: scope.configurationHash,
      EnvelopeHash: scope.envelopeHash, LaunchToken: token }).map(([key,value]) => ({key,value})) };
  return { scope, snapshot };
}
test('target requires exact task, slot, image, tags, lease and experiment scope', () => {
  const {scope,snapshot} = fixture(); assert.equal(eligibleTarget(scope,snapshot,1000),snapshot.taskArn);
  for (const patch of [{clusterArn:'foreign'}, {taskArn:'foreign'}, {slotTaskArn:'foreign'},
    {taskDefinitionArn:scope.taskDefinitionArn.replace(':5',':4')}, {imageDigest:'foreign'}, {slotEnvelopeHash:'foreign'},
    {startedBy:'foreign'}, {partition:1}, {leaseExpires:1000}, {observedAt:990}, {observedAt:1001},
    {tags:[]}, {tags:[...snapshot.tags,snapshot.tags[0]]}, {maxStarts:4}, {maxConcurrent:3}])
    assert.throws(()=>eligibleTarget(scope,{...snapshot,...patch},1000));
});
test('completed, late, stopped and replacement observations are inconclusive', () => {
  const {scope,snapshot}=fixture();
  for(const patch of [{partitionComplete:true},{workflowStatus:'SUCCEEDED'},{taskStatus:'STOPPED'},
    {desiredStatus:'STOPPED'},{cancelled:true},{totalStarts:3},{deadline:1400}])
    assert.equal(eligibleTarget(scope,{...snapshot,...patch},1000),undefined);
});
test('durable claim permits only one request across concurrent driver instances', async () => {
  const {scope,snapshot}=fixture(); let claimed=false,stops=0;
  const ports={async inspect(){return snapshot;},async claim(){if(claimed)return false;claimed=true;return true;},
    async stop(arn:string){assert.equal(arn,snapshot.taskArn);stops++;}};
  const results=await Promise.all([interruptOnce(scope,ports,()=>1000),interruptOnce(scope,ports,()=>1000)]);
  assert.deepEqual(results.sort(),['already-claimed','stop-requested']);assert.equal(stops,1);
});
test('uncertain stop never retries and restart sees consumed intent', async () => {
  const {scope,snapshot}=fixture();let claimed=false,calls=0;
  const ports={async inspect(){return snapshot;},async claim(){if(claimed)return false;claimed=true;return true;},
    async stop(){calls++;throw new Error('uncertain');}};
  await assert.rejects(interruptOnce(scope,ports,()=>1000),/uncertain/);
  assert.equal(await interruptOnce(scope,ports,()=>1000),'already-claimed');assert.equal(calls,1);
});
test('finished task after intent is not stopped; failed claim causes no stop', async () => {
  const {scope,snapshot}=fixture();let reads=0;
  assert.equal(await interruptOnce(scope,{async inspect(){return {...snapshot,partitionComplete:++reads>1};},
    async claim(){return true;},async stop(){assert.fail('must not stop');}},()=>1000),'inconclusive');
  await assert.rejects(interruptOnce(scope,{async inspect(){return snapshot;},async claim(){throw new Error('claim unavailable');},
    async stop(){assert.fail('must not stop');}},()=>1000),/claim unavailable/);
});
