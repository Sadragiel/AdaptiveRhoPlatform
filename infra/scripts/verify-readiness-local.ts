import assert from 'node:assert/strict';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { setTimeout as delay } from 'node:timers/promises';
import { LeaseTransport } from '../lib/cloud-worker-leases.js';
import { InterruptionReadiness, readyForInterruption } from '../lib/interruption-readiness.js';
const scope = { work: { experimentId: 'step14b-interrupt-readiness-local', taskClass: 'execution' as const,
  configurationHash: `sha256:${'a'.repeat(64)}` }, specSha256: `sha256:${'b'.repeat(64)}` };
const owner = '11111111-1111-4111-8111-111111111111';
async function main() {
  const [endpoint, mode] = process.argv.slice(2);
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[0-9]+$/); assert.ok(['create','resume'].includes(mode));
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 }, credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' } });
  try {
    for(let i=0;;i++){try {await raw.send(new ListTablesCommand({Limit:1}));break;}catch(e){if(i>=30)throw e;await delay(250);}}
    const doc = DynamoDBDocumentClient.from(raw), leases = new LeaseTransport(doc,'adaptive-rho-dev-control-metadata',0);
    const ready = new InterruptionReadiness(doc), clock = () => Math.floor(Date.now()/1000);
    if(mode==='create') {
      await raw.send(new CreateTableCommand({TableName:'adaptive-rho-dev-control-metadata',BillingMode:'PAY_PER_REQUEST',
        AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}],
        KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}]}));
      await doc.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:{pk:`EXPERIMENT#${scope.work.experimentId}`,sk:'METADATA',
        status:'EXECUTION_QUEUED',configuration_hash:scope.work.configurationHash},ConditionExpression:'attribute_not_exists(pk)'}));
      const lease = await leases.claim(scope.work,owner,clock(),3); assert.equal(lease.fence,1);
      await assert.rejects(ready.publish(scope,{owner:'22222222-2222-4222-8222-222222222222',fence:1},clock(),clock()+120));
      const at=clock();
      const results=await Promise.allSettled(Array.from({length:8},()=>ready.publish(scope,lease,at,at+120)));
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(readyForInterruption(await ready.read(scope),await leases.inspect(scope.work),clock(),scope.specSha256),true);
      console.log(JSON.stringify({mode,passed:true,oneOfEight:true,realDynamoDB:true}));return;
    }
    const r=await ready.read(scope);assert.ok(r);assert.equal(r.owner,owner);
    await assert.rejects(ready.publish(scope,{owner,fence:1},clock(),clock()+120));
    let lease=await leases.inspect(scope.work);assert.equal(lease?.fence,1);
    const expiry=lease!.lease_expires;
    // Real wall-clock expiry. Never mutate lease timestamps or advance a fake clock.
    console.log(JSON.stringify({event:'waiting_real_lease_expiry',seconds:Math.max(0,expiry-clock()+1)}));
    while(clock()<=expiry) await delay(Math.min(1000,(expiry-clock()+1)*1000));
    assert.equal(readyForInterruption(r,lease,clock(),scope.specSha256),false);
    const replacement=await leases.claim(scope.work,'33333333-3333-4333-8333-333333333333',clock(),3);
    assert.equal(replacement.fence,2);
    await assert.rejects(leases.heartbeat(scope.work,{owner,fence:1},clock()));
    lease=await leases.inspect(scope.work);
    assert.equal(readyForInterruption(r,lease,clock(),scope.specSha256),false);
    await assert.rejects(ready.publish(scope,replacement,clock(),clock()+120));
    await leases.complete(scope.work,replacement,clock(),{key:`jobs/execution/${scope.work.experimentId}/${'a'.repeat(64)}/objects/${'c'.repeat(64)}`,
      versionId:'local-only',sha256:`sha256:${'c'.repeat(64)}`,bytes:1});
    assert.equal((await leases.inspect(scope.work))?.status,'COMPLETE');
    console.log(JSON.stringify({mode,passed:true,persistedAcrossRestart:true,realExpiry:true,replacementFence:2,oldOwnerRejected:true,
      staleReadyRejected:true,resultArtifact:'synthetic-reference-not-scientific-result',awsCalls:false}));
  } finally {raw.destroy();}
}
main().catch(e=>{console.error(e.name);process.exitCode=1;});
