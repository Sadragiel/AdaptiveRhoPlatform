import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyDeliveryResults, DeliveryResultScope } from '../scripts/support/delivery-results.js';
import { monitorDeliverySession } from '../scripts/support/delivery-session.js';
import { DeliveryInvocationIntent } from '../scripts/support/delivery-intent.js';
import { contentHash, workKey } from '../lib/cloud-worker-contract.js';
import { probePlanHash, DeliveryProbePlan } from '../lib/delivery-probe.js';
function artifacts() {
  const scope: DeliveryResultScope = { work: { taskClass:'execution',experimentId:'step14b-delivery-20260911-local001',
    configurationHash:`sha256:${'a'.repeat(64)}` }, imageDigest:`sha256:${'b'.repeat(64)}`,
    inputSha256:`sha256:${'c'.repeat(64)}`,codeRevision:'d'.repeat(40),contextSha256:`sha256:${'e'.repeat(64)}`,
    policySha256:`sha256:${'f'.repeat(64)}`,expectedDiscreteLog:'203' };
  const objects = new Map<string,Buffer>();
  const put = (value:any) => { const b=Buffer.from(JSON.stringify(value)),hash=contentHash(b); objects.set(hash,b);
    return {key:`${workKey(scope.work)}/objects/${hash.slice(7)}`,versionId:'v1',sha256:hash,bytes:b.length}; };
  const embed = (value:any) => { const b=Buffer.from(JSON.stringify(value)); return {base64:b.toString('base64'),sha256:contentHash(b)}; };
  const base = {schema_version:'14A.1',experiment_id:scope.work.experimentId,configuration_hash:scope.work.configurationHash,
    image_digest:scope.imageDigest,input_sha256:scope.inputSha256,code_revision:scope.codeRevision,
    context_sha256:scope.contextSha256,policy_sha256:scope.policySha256};
  const parts = [0,1].map(partition_index=>{
    const result=embed({experiment_id:scope.work.experimentId,configuration_hash:scope.work.configurationHash,verified:true,discrete_log:'203'});
    const manifest=embed({experiment_id:scope.work.experimentId,configuration_hash:scope.work.configurationHash,
      complete:true,runner_version:'step14a.1',result_sha256:result.sha256,selected_policy_sha256:scope.policySha256});
    return {...base,partition_index,files:{'result.json':result,'manifest.json':manifest}};
  });
  const aggregate:any = {...base,partitions:parts.map(put),verified:true,discrete_log:'203'};
  const output = () => JSON.stringify({schema_version:'1.0.0',experiment_id:scope.work.experimentId,
    configuration_hash:scope.work.configurationHash,artifact:put(aggregate)});
  const read = async (_:any,ref:any) => objects.get(ref.sha256)!;
  return {scope,objects,parts,aggregate,put,output,read};
}
test('delivery results verify aggregate, two partitions and embedded manifest hashes',async()=>{
  const f=artifacts();await verifyDeliveryResults(f.scope,f.output(),f.read);
});
test('wrong input, corrupt bytes and falsely verified aggregate are rejected',async()=>{
  const a=artifacts();a.aggregate.input_sha256=`sha256:${'0'.repeat(64)}`;
  await assert.rejects(verifyDeliveryResults(a.scope,a.output(),a.read));
  const b=artifacts();await assert.rejects(verifyDeliveryResults(b.scope,b.output(),async()=>Buffer.from('{}')));
  const c=artifacts();c.aggregate.verified=false;await assert.rejects(verifyDeliveryResults(c.scope,c.output(),c.read));
});
test('partition substitution and invalid embedded manifest are rejected despite valid outer hashes',async()=>{
  const a=artifacts();a.aggregate.partitions[1]=a.aggregate.partitions[0];await assert.rejects(verifyDeliveryResults(a.scope,a.output(),a.read));
  const b=artifacts();b.parts[0].files['manifest.json'].sha256=`sha256:${'0'.repeat(64)}`;
  b.aggregate.partitions[0]=b.put(b.parts[0]);await assert.rejects(verifyDeliveryResults(b.scope,b.output(),b.read));
});
test('foreign artifact path is rejected before storage reads',async()=>{
  const f=artifacts(),output=JSON.parse(f.output());output.artifact.key='foreign/key';
  await assert.rejects(verifyDeliveryResults(f.scope,JSON.stringify(output),async()=>{assert.fail('read forbidden');}));
});
test('composed read-only resume verifies stored artifacts and all delivery receipts without writes',async()=>{
  const f=artifacts(),dir=await mkdtemp(join(tmpdir(),'adaptive-rho-session-'));
  const plan:DeliveryProbePlan={version:'14B.delivery.1',experimentId:f.scope.work.experimentId,
    configurationHash:f.scope.work.configurationHash,imageDigest:f.scope.imageDigest,expiresAt:3000};
  const receipts=[1,2,3].map(n=>`00000000-0000-0000-0000-00000000000${n}`);
  const scope={plan,accountId:'000000000000',envelopeHash:'a'.repeat(64),reservedMicroUsd:1,monthlyReservedMicroUsd:1,month:'2026-09',deadline:1900};
  try {
    const intent=new DeliveryInvocationIntent(dir,plan);await intent.claim(1000);let reports=0;
    const result=await monitorDeliverySession({snapshot:{scope,async read(){return {
      state:{admission:{deadline:1900},starts:2,active:0},globalActive:0,receipts,probePlanHash:probePlanHash(plan),
      workflow:{status:'SUCCEEDED',output:f.output()},allTasksStopped:true
    } as any;}},intent,readArtifact:f.read,
      async cli(args){assert.equal(args[0],'logs');return JSON.stringify({events:receipts.map(id=>({timestamp:1500000,
        message:JSON.stringify({schema_version:'1.0.0',event:'coordinator_delivery',message_id_sha256:contentHash(Buffer.from(id)),
          receive_count:1,outcome:'complete'})}))});},
      async cleanup(){assert.fail('resume cannot mutate');},async sleep(){assert.fail('already complete');},report(){reports++;}
    },f.scope,()=>1600,{resume:true,cleanupApproved:false});
    assert.equal(result,'passed');assert.equal(reports,1);
  } finally {for(const name of await readdir(dir))await unlink(join(dir,name));await rmdir(dir);}
});
test('resume refuses cleanup authority before any cloud access',async()=>{
  const f=artifacts(),plan:DeliveryProbePlan={version:'14B.delivery.1',experimentId:f.scope.work.experimentId,
    configurationHash:f.scope.work.configurationHash,imageDigest:f.scope.imageDigest,expiresAt:3000};
  await assert.rejects(monitorDeliverySession({snapshot:{scope:{plan}}} as any,f.scope,()=>1600,
    {resume:true,cleanupApproved:true}),/read-only/);
});
