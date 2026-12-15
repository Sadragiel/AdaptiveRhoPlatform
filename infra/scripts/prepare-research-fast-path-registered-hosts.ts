/** Local-only stage-four proposal from immutable stage completions. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {planActiveFinalizerCompanionRenewalV2,planActiveRegisteredHostsAfterCompanionV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import type {ScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const digest=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>digest(JSON.stringify(v));
const rel=(path:string)=>join(source,path);
const load=(path:string)=>JSON.parse(readFileSync(rel(path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const exact=(path:string,sha:string)=>assert.equal(digest(readFileSync(rel(path))),sha,`immutable receipt: ${path}`);
const validatorPath='step4-six-stage-execution-20261010/active-validator/completion.json';
const finalizerPath='step4-six-stage-execution-20261010/active-finalizer-after-validator/completion.json';
const companionPath='step4-six-stage-execution-20261010/active-companion/completion.json';
const baselinePath='step4-six-stage-execution-20261010/active-companion/baseline.json';
const launchPath='step4-launch-plan-20261010/publication-ack.json';
exact(validatorPath,'sha256:a3ae5569fc5061d03f909dd315820d82101c458dd40bdfcb4aa985f828d737e8');
exact(finalizerPath,'sha256:792daa5475fc3314db5b82b5fe76a6a9b75527b739e55bb97485f2955c7128a8');
exact(companionPath,'sha256:bf30dfd1d86003b105492049d11b71e80120e62fce2f19798fc6343b56030e69');
const validator=load(validatorPath),finalizer=load(finalizerPath),companion=load(companionPath);
assert.equal(finalizer.validatorCompletionReceiptSha256,digest(readFileSync(rel(validatorPath))));
assert.equal(companion.finalizerCompletionReceiptSha256,digest(readFileSync(rel(finalizerPath))));
const baseline=load(baselinePath);
assert.equal(hash(baseline),finalizer.templateHash);
const companionPlan=planActiveFinalizerCompanionRenewalV2(baseline,finalizer.templateHash,
  'v2-adaptive-acceptance-20260917','v2-adaptive-e2e-20261009125600',
  'sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e',
  finalizer.qualifiedVersionArn,'ScientificV2CampaignFinalizerVersion780c11ecf9cc5d4b');
assert.equal(companionPlan.afterTemplateHash,companion.templateHash);
const before=companionPlan.template as any;
const old=JSON.parse(before.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE);
const launch=load(launchPath);
assert.equal(launch.schemaVersion,'research-fast-path.launch-plan-ack.1');
assert.equal(launch.sha256,'sha256:c99e5bdd24861df84500ba5cf364c4a538ff22253ae1d7e63558aa038e9e796a');
assert.equal(launch.bytes,4531);
assert.equal(launch.key,`scientific-v2/launch-plans/v2-adaptive-e2e-20261009125600/${launch.sha256.slice(7)}.json`);
assert(launch.versionId && launch.versionId!=='null');
const profile:ScientificUpstreamProfileV2={...old,campaignId:'v2-adaptive-e2e-20261009125600',
  scopeHash:validator.scopeHash,
  validator:{functionArn:validator.qualifiedVersionArn,codeHash:validator.imageDigest},
  completion:{finalizerArn:finalizer.qualifiedVersionArn,companionVersionArn:companion.qualifiedVersionArn},
  plan:{key:launch.key,version:launch.versionId,sha256:launch.sha256,bytes:launch.bytes}};
const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;
const receipt=(kind:'observer'|'dispatcher')=>{
  const code=before.Resources[`ScientificV2${kind[0].toUpperCase()+kind.slice(1)}Function`].Properties.Code;
  assert.equal(code.S3Bucket,bucket);
  const match=code.S3Key.match(new RegExp(`^scientific-v2/${kind==='dispatcher'?'launching-dispatcher':kind}/([a-f0-9]{64})\\.zip$`));
  assert(match && code.S3ObjectVersion && code.S3ObjectVersion!=='null');
  return {bucket,key:code.S3Key,versionId:code.S3ObjectVersion,
    sha256Base64:Buffer.from(match[1],'hex').toString('base64')};
};
const controllerHex='d2e6cb82cb632c1dfca9b253e3ecf6fefe0b5f25cfe09da2defabb586a1b70b6';
const controller={bucket,key:`scientific-v2/controller/${controllerHex}.zip`,
  versionId:'uOWd8aGsIp8xREq4R_ueEKqPEFEnx8F.',
  sha256Base64:Buffer.from(controllerHex,'hex').toString('base64')};
const receipts={controller,observer:receipt('observer'),dispatcher:receipt('dispatcher')};
const projected=planActiveRegisteredHostsAfterCompanionV2(before,companion.templateHash,
  'v2-adaptive-acceptance-20260917',profile,receipts);
assert.deepEqual(projected.modifiedFunctionLogicalIds,
  ['ScientificV2ControllerFunction','ScientificV2ObserverFunction','ScientificV2DispatcherFunction']);
const sourceFiles=['infra/lib/scientific-active-campaign-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/scientific-upstream-registry-v2.ts',
  'infra/scripts/prepare-research-fast-path-registered-hosts.ts',
  'infra/scripts/run-research-fast-path-registered-hosts-stage.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(p=>[p,digest(readFileSync(join(root,p)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={schemaVersion:'research-fast-path.active-registered-hosts-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-REGISTERED-HOSTS-20261010',
  status:'PROPOSED_NOT_AUTHORIZED',campaign:profile.campaignId,region:'us-east-1',
  phase:'active-registered-hosts',stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',
  sourceInventorySha256:digest(inventoryBytes),
  validatorCompletionReceiptSha256:digest(readFileSync(rel(validatorPath))),
  finalizerCompletionReceiptSha256:digest(readFileSync(rel(finalizerPath))),
  companionCompletionReceiptSha256:digest(readFileSync(rel(companionPath))),
  beforeTemplateSha256:companion.templateHash,afterTemplateSha256:projected.afterTemplateHash,
  otherStackTemplateSha256:'sha256:58957423030770655c9175bb9e134e980a5fa3d5e6395e7a551b15fe1f210445',
  changeSetName:`research-fast-path-registered-hosts-${projected.afterTemplateHash.slice(7,23)}`,
  profileHash:hash(profile),launchPlanSha256:launch.sha256,
  controllerZipSha256:`sha256:${controllerHex}`,controllerZipVersionId:controller.versionId,
  addedVersionLogicalIds:projected.addedVersionLogicalIds,
  maxAdditionalWrites:{conditionalTemplatePutObject:1,CreateChangeSet:1,ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only two-stack/workload/budget and immutable-receipt preflight',
    'verify exact versioned controller ZIP, launch plan, and qualified validator/finalizer/companion',
    'conditional immutable template publication, one CreateChangeSet, both-view strict review before ExecuteChangeSet',
    'stable UPDATE_COMPLETE and exact three qualified Lambda readbacks'],
  prohibited:['IAM changes','routing mutation','funding or campaign registration',
    'Fargate, workflow or manual Lambda invocation','change-set deletion','automatic retry'],
  stopOn:['AccessDenied','drift','active workload','review mismatch','rollback','uncertain AWS call'],
  executionAuthorized:false};
const manifest={schemaVersion:'research-fast-path.active-registered-hosts-manifest.1',
  approvalId:packet.approvalId,packetSha256:digest(JSON.stringify(packet,null,2)+'\n'),
  sourceInventorySha256:packet.sourceInventorySha256,baselineTemplateSha256:packet.beforeTemplateSha256,
  proposedTemplateSha256:packet.afterTemplateSha256,plannedAwsWrites:3,executed:false};
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
mkdirSync(out);
for(const [name,value] of [['source-inventory.json',inventoryBytes],['packet.json',redact(packet)],
  ['manifest.json',redact(manifest)],['profile.redacted.json',redact(profile)],
  ['projected-template.redacted.json',redact(projected.template)] ] as const)
  writeFileSync(join(out,name),value,{flag:'wx'});
console.log(JSON.stringify({directory:out,sourceInventorySha256:digest(inventoryBytes),
  manifestSha256:digest(redact(manifest)),packetSha256:digest(redact(packet)),
  beforeTemplateSha256:packet.beforeTemplateSha256,afterTemplateSha256:packet.afterTemplateSha256}));
