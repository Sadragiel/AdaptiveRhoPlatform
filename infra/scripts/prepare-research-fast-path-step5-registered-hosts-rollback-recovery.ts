/** Local immutable recovery proposal after the Step 5 registered-hosts rollback. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {planRegisteredHostArtifactReadPolicy} from '../lib/research-fast-path-registered-host-artifact-read.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(base,'step5-log-options-registered-hosts-rollback-recovery-proposal-20261012');
const run=join(base,'step5-log-options-six-stage-execution-20261012');
const stage=join(run,'registered-hosts');
const diagnosticDir=join(base,'step5-log-options-registered-hosts-rollback-diagnostic-20261012');
const diagnosticName='89299e294fdcb00fea5a25f33917b48afebbe5415948a910a2a75f304013013f.json';
const diagnosticPath=join(diagnosticDir,diagnosticName);
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const redact=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const parse=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const receipt=(path:string)=>sha(readFileSync(path));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,
  '--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:90000,
  maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();
 return raw?JSON.parse(raw):{};};

const diagnosticBytes=readFileSync(diagnosticPath);
assert.equal(sha(diagnosticBytes),'sha256:'+diagnosticName.slice(0,-5));
const diagnostic=JSON.parse(diagnosticBytes.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
assert.equal(diagnostic.stackStatus,'UPDATE_ROLLBACK_COMPLETE');
assert.equal(diagnostic.rollbackWriteRequired,false);
assert.equal(diagnostic.liveTemplateSha256,'sha256:4de1220b20f5c63a3d538db3cf064040b6e02e99d0b1d5ad7e2287aca3d1a45d');
assert.equal(diagnostic.proposedTemplateSha256,'sha256:c54c86bff796a84f257a70669273697b58baaeb125a4f30239417d502f58df14');
assert(Object.values(diagnostic.requiredZipPermissions).every((value:any)=>value.allowed===false));
const zip= parse(join(base,'step5-log-options-zip-publication-20261012/completion.json'));
const policyArn=`arn:aws:iam::${account}:policy/AdaptiveRhoAdaptiveUpstreamArtifactRead`;
const metadata=cli(['iam','get-policy','--policy-arn',policyArn]).Policy;
assert.equal(metadata.DefaultVersionId,'v2');
const before=cli(['iam','get-policy-version','--policy-arn',policyArn,
  '--version-id',metadata.DefaultVersionId]).PolicyVersion.Document;
assert.equal(hash(before),'sha256:3c3b05f913b44cb6a8cb2eb60b30f9216c04861ee5d4b6f490a43854c12de9d6');
const iam=planRegisteredHostArtifactReadPolicy(before,zip.receipts);
const sourceFiles=['infra/lib/research-fast-path-registered-host-artifact-read.ts',
  'infra/scripts/diagnose-research-fast-path-step5-registered-hosts-rollback.ts',
  'infra/scripts/prepare-research-fast-path-step5-registered-hosts-rollback-recovery.ts',
  'infra/scripts/run-research-fast-path-step5-deployment-stage.ts',
  'infra/lib/scientific-active-campaign-rebind-v2.ts','infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/research-fast-path-routing.ts','infra/lib/research-fast-path-runtime-iam.ts',
  'infra/test/research-fast-path-registered-host-artifact-read.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',files:Object.fromEntries(
  sourceFiles.map(path=>[path,sha(readFileSync(join(root,path)))]))};
const inventoryBytes=Buffer.from(JSON.stringify(inventory,null,2)+'\n');
const completed={
  originalPacketSha256:receipt(join(base,'step5-log-options-recovery-proposal-v6-attempt2-20261012/packet.json')),
  iamRepairCompletionSha256:receipt(join(base,'step5-log-options-iam-execution-20261012/completion.json')),
  materializationCompletionSha256:receipt(join(base,'step5-log-options-materialization-20261012/completion.json')),
  zipPublicationCompletionSha256:receipt(join(base,'step5-log-options-zip-publication-20261012/completion.json')),
  validatorCompletionSha256:receipt(join(run,'validator/completion.json')),
  finalizerCompletionSha256:receipt(join(run,'finalizer/completion.json')),
  companionCompletionSha256:receipt(join(run,'companion/completion.json')),
  registeredTemplatePublicationSha256:receipt(join(stage,'publish-readback.json')),
  registeredCreateAckSha256:receipt(join(stage,'create-ack.json')),
  registeredReviewSha256:receipt(join(stage,'review.json')),
  registeredExecuteAckSha256:receipt(join(stage,'execute-ack.json'))};
assert.equal(completed.originalPacketSha256,'sha256:dd7c707ab8b6f75deb40d44049de505837819298cbb303f87839e8be6e0e5ed1');
const approvalId='RESEARCH-FAST-PATH-STEP5-REGISTERED-HOSTS-ROLLBACK-RECOVERY-AND-CONTINUE-20261012';
const packet={schemaVersion:'research-fast-path.step5-registered-hosts-rollback-recovery.1',
  status:'PROPOSED_NOT_AUTHORIZED',approvalId,campaignId:'v2-adaptive-e2e-20261012002000',
  sourceInventorySha256:sha(inventoryBytes),diagnosticEvidenceSha256:sha(diagnosticBytes),
  liveRollbackBaselineSha256:diagnostic.liveTemplateSha256,targetTemplateSha256:diagnostic.proposedTemplateSha256,
  failedChangeSetName:'research-fast-path-step5-registered-hosts-c54c86bff796a84f',
  recoveryChangeSetName:'research-fast-path-step5-registered-hosts-recovery-c54c86bff796a84f',
  executionRoleArtifactReadPolicy:{policyArn,observedDefaultVersionId:metadata.DefaultVersionId,
    beforeHash:iam.beforeHash,afterHash:iam.afterHash,afterCompactLength:iam.compactLength,
    addedSids:iam.addedSids,manualPrerequisite:true,agentIamWritesAuthorized:0},completedNoWriteAdoptions:completed,
  continuation:{registeredHosts:{conditionalTemplatePutObject:0,CreateChangeSet:1,ExecuteChangeSet:1},
    remainingWorkflows:{conditionalTemplatePutObject:1,CreateChangeSet:1,ExecuteChangeSet:1},
    parent:{conditionalTemplatePutObject:1,CreateChangeSet:1,ExecuteChangeSet:1},
    routingInsert:1,operatorMutations:4,parentWorkflowStarts:1,
    combinedReservationMicroUsd:999440,adaptiveChildMicroUsd:167000,maxSimultaneousWorkers:2},
  requiredGates:['manual exact policy update, then exact default-document readback',
    'fresh two-stack, zero workload, target-identity, ledger and Budget preflight',
    'new registered-hosts change set using exact existing versioned template',
    'strict semantic review before each ExecuteChangeSet','exact qualified host/workflow/parent readback',
    'durable one-shot routing, registration, two funding calls and one parent start',
    'monitoring and six-stage result verification'],
  prohibited:['repeat IAM/settings/launch-plan/ZIP/validator/finalizer/companion writes',
    'repeat registered-hosts template publication','reuse, recreate, execute or delete failed change set',
    'automatic retry or redrive','additional campaign or parent start','manual Lambda invocation'],
  executionAuthorized:false};
const packetBytes=Buffer.from(JSON.stringify(packet,null,2)+'\n');
const manifest={schemaVersion:'research-fast-path.step5-registered-hosts-rollback-recovery-manifest.1',
  approvalId,packetSha256:sha(packetBytes),sourceInventorySha256:sha(inventoryBytes),
  diagnosticEvidenceSha256:sha(diagnosticBytes),iamBeforeHash:iam.beforeHash,iamAfterHash:iam.afterHash,
  remainingAwsWrites:{iam:0,conditionalS3PutObject:2,cloudFormation:8,routing:1,operatorMutations:4},
  parentWorkflowStarts:1,preparedAt:new Date().toISOString(),executed:false};
const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
const beforeBytes=Buffer.from(redact(iam.before)),afterBytes=Buffer.from(redact(iam.after));
const instructions=`# Required manual IAM prerequisite\n\nUpdate the existing managed policy \`AdaptiveRhoAdaptiveUpstreamArtifactRead\` only.\nCreate one new policy version from \`iam-after.redacted.json\` after replacing \`<ACCOUNT_ID>\` with the AWS account ID, and make it default. Do not attach a new policy. If AWS reports the five-version limit, delete only the oldest non-default version, then create the new default version. Do not modify \`AdaptiveRhoPlatformCloudFormationExecutionDev\`.\n\nExpected exact document hash after account restoration: \`${iam.afterHash}\`. The proposal will not execute any AWS write until exact readback proves this document.\n`;
const prompt=`Погоджую \`${approvalId}\` для manifest \`${sha(manifestBytes)}\`, packet \`${sha(packetBytes)}\` і source inventory \`${sha(inventoryBytes)}\`. Підтверджую, що existing policy \`AdaptiveRhoAdaptiveUpstreamArtifactRead\` вручну оновлена до exact after document \`${iam.afterHash}\`. Після свіжого read-only preflight дозволяю створити й після strict review виконати новий registered-hosts recovery change set з exact no-write adoption наявного versioned template; потім завершити remaining-workflows, parent, один conditional routing insert, максимум чотири operator mutations і рівно один parent workflow start для campaign \`v2-adaptive-e2e-20261012002000\` у межах packet. Старі завершені writes не повторювати, failed change set не використовувати й не видаляти. При drift, active workload, AccessDenied, review mismatch, rollback, budget mismatch або uncertain AWS call зупинитися.`;
mkdirSync(out);
for(const [name,bytes] of [['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes],['iam-before.redacted.json',beforeBytes],['iam-after.redacted.json',afterBytes],
  ['IAM_UPDATE_INSTRUCTIONS.md',Buffer.from(instructions)],['approval-prompt.txt',Buffer.from(prompt+'\n')]] as const)
  writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,approvalId,diagnosticEvidenceSha256:sha(diagnosticBytes),
  iamBeforeHash:iam.beforeHash,iamAfterHash:iam.afterHash,iamAfterCompactLength:iam.compactLength,
  sourceInventorySha256:sha(inventoryBytes),manifestSha256:sha(manifestBytes),packetSha256:sha(packetBytes),
  awsWrites:0}));
