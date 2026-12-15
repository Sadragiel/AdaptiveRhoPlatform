import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const path=resolve(__dirname,'../../artifacts/research-fast-path/20261009-simplified-path/step4-complete-e2e-request-v3-20261011/request-b.json');

test('step 4 request B is untimed, bounded and excludes preparation writes',()=>{
 const raw=readFileSync(path,'utf8'),p=JSON.parse(raw);
 assert.equal(raw,JSON.stringify(p)+'\n');
 assert.equal(p.status,'READY_FOR_APPROVAL_B');assert.equal(p.executionAuthorized,false);
 assert.equal(p.campaign,'v2-adaptive-e2e-20261009125600');
 assert.equal(p.justInTimeMaterialization.approvalDoesNotExpire,true);
 assert.equal(p.justInTimeMaterialization.maximumServiceWindowSeconds,57600);
 assert.equal(p.finalBindings.routing.maximumWrites,1);
 assert.equal(p.finalBindings.routing.mode,'conditional-insert-only');
 assert.deepEqual({cloudFormation:p.finalBindings.cloudFormationWrites,
  capsule:p.finalBindings.capsulePublications,iam:p.finalBindings.iamWrites},{cloudFormation:0,capsule:0,iam:0});
 assert.deepEqual(p.operator.phases,['register','fund-validator-observer','fund-launch','start-parent']);
 assert.equal(p.operator.maximumMutationCalls,4);assert.equal(p.operator.workflowStarts,1);
 assert.equal(p.operator.automaticRetries,false);assert.equal(p.operator.maximumConcurrentWorkers,2);
 assert.equal(p.budget.combinedInternalReservationMicroUsd,999440);
 assert.equal(p.budget.adaptiveChildMaximumMicroUsd,167000);
 assert.match(p.immutableInputs.capacityRepairCompletionSha256,/^sha256:[a-f0-9]{64}$/);
 assert.match(p.immutableInputs.finalReadinessEvidenceSha256,/^sha256:[a-f0-9]{64}$/);
 assert(p.excluded.includes('research campaign start'));
 assert(!('deadline' in p)&&!('expiresAt' in p),'approval request must not carry a wall-clock expiry');
});
