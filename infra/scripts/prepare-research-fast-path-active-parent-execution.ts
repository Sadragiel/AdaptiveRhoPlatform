/** Local-only immutable execution proposal; no AWS call or deployment authority. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const prior=join(source,'step4-active-parent-local-proposal-20261011');
const out=join(source,'step4-active-parent-execution-proposal-20261011');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const priorPacketBytes=readFileSync(join(prior,'packet.json'));
assert.equal(sha(priorPacketBytes),'sha256:8ce4d927ca143cb3a8eb2a9a2bae6ae8483e50dd971a04fc6fa3c7433cdaa8da');
const old=JSON.parse(priorPacketBytes.toString('utf8'));
assert.equal(old.executionAuthorized,false);
assert.equal(old.beforeTemplateSha256,'sha256:58957423030770655c9175bb9e134e980a5fa3d5e6395e7a551b15fe1f210445');
assert.equal(old.afterTemplateSha256,'sha256:1829a9d7c65ac5776554e6d43ef4331c90cbd569e7e43334acded07a3c10ea5f');
const templateBytes=readFileSync(join(prior,'projected-template.redacted.json'));
assert.equal(sha(templateBytes),old.projectedTemplateSha256);
const diagnosticPath=join(source,'step4-active-parent-routing-inspection-20261011',
  old.diagnosticEvidenceSha256.slice(7)+'.json');
assert.equal(sha(readFileSync(diagnosticPath)),old.diagnosticEvidenceSha256);
const hostPath=join(source,
  'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery/completion.json');
const workPath=join(source,'step4-six-stage-execution-20261010/active-remaining-workflows/completion.json');
assert.equal(sha(readFileSync(hostPath)),old.registeredHostsCompletionSha256);
assert.equal(sha(readFileSync(workPath)),old.remainingWorkflowsCompletionSha256);
const work=JSON.parse(readFileSync(workPath,'utf8'));
assert.equal(work.templateHash,'sha256:af21bf6cf390aa64d94a3ffc7f40834b9854e2eee24e94491c068f154c9dd1df');
const sourceFiles=['infra/lib/scientific-active-parent-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/scripts/run-research-fast-path-active-parent-stage.ts',
  'infra/scripts/prepare-research-fast-path-active-parent-execution.ts',
  'infra/test/scientific-active-parent-rebind-v2.test.ts',
  'infra/test/scientific-active-rebind-review-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(p=>[p,sha(readFileSync(join(root,p)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={schemaVersion:'research-fast-path.active-parent-execution-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-PARENT-20261011',status:'PROPOSED_NOT_AUTHORIZED',
  phase:'active-parent',stack:old.stack,region:old.region,campaign:'v2-adaptive-e2e-20261009125600',
  sourceInventorySha256:sha(inventoryBytes),
  localProjectionPacketSha256:sha(priorPacketBytes),
  diagnosticEvidenceSha256:old.diagnosticEvidenceSha256,
  registeredHostsCompletionSha256:old.registeredHostsCompletionSha256,
  remainingWorkflowsCompletionSha256:old.remainingWorkflowsCompletionSha256,
  beforeTemplateSha256:old.beforeTemplateSha256,afterTemplateSha256:old.afterTemplateSha256,
  executionTemplateSha256:work.templateHash,
  oldDispatcherArn:old.oldDispatcherArn,newDispatcherArn:old.newDispatcherArn,
  modifiedLogicalIds:old.modifiedLogicalIds,
  changeSetName:`research-fast-path-active-parent-${old.afterTemplateSha256.slice(7,23)}`,
  maxAdditionalWrites:{conditionalTemplatePutObject:1,CreateChangeSet:1,
    ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only two-stack/workload/budget and exact-receipt preflight',
    'one conditional immutable versioned template publication and readback',
    'one CreateChangeSet and strict both-view review of exact parent and invoke-policy effects',
    'one ExecuteChangeSet only after separate exact approval and repeated review',
    'stable UPDATE_COMPLETE and live parent definition readback with four new dispatcher references'],
  prohibited:['other IAM changes','routing mutation','funding','campaign registration',
    'Fargate/workflow start','manual Lambda invocation','change-set deletion','automatic retry'],
  stopOn:['AccessDenied','drift','active workload','review mismatch','rollback','uncertain AWS call'],
  executionAuthorized:false};
const packetBytes=JSON.stringify(packet,null,2)+'\n';
const manifest={schemaVersion:'research-fast-path.active-parent-execution-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),
  sourceInventorySha256:sha(inventoryBytes),projectedTemplateSha256:old.projectedTemplateSha256,
  maximumAwsWrites:3,executed:false};
const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
mkdirSync(out);
for(const [name,bytes] of [['projected-template.redacted.json',templateBytes],
  ['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes]] as const)writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,sourceInventorySha256:sha(inventoryBytes),
  manifestSha256:sha(manifestBytes),packetSha256:sha(packetBytes),awsCalls:0,awsWrites:0}));
