/** Prepare one non-authorizing proposal after the bundled-client regression.
 * AWS calls are confined to read-only preflight and exact finalizer readback. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {GetObjectCommand, S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseResearchFastPathQualifiedPacket, qualifiedAdaptiveHostEvidence} from '../lib/research-fast-path-qualified-packet.js';

const root = resolve(__dirname, '../..');
const base = 'artifacts/research-fast-path/bundled-sdk-guard-20261127';
const out = `${base}-proposal`;
const packetPath = `${base}-qualified-packet.json`;
const sourcePolicyDir = `${base}-live-policy-baseline`;
const priorStatus = 'artifacts/step14b/research-fast-path-step5-continuation-20261123T202816Z/status-9f5a9965-b8bb-4f10-a620-8f6a5e564d59.json';
const originalPackage = 'artifacts/step14b/adaptive-host-package-f073a85e10114ed4845f94344a3bc0ff';
const repairedPackage = 'artifacts/step14b/adaptive-host-package-9cfd0913871e43ab8e5e071359775215';
const verification = `${repairedPackage}/verification-1795736042550/verification.json`;
const fixture = 'artifacts/step14b/pilot-lineage-runtime-6c678c28dd7b9894/fixture.json';

const approvalId = 'RESEARCH-FAST-PATH-BUNDLED-SDK-GUARD-REPAIR-AND-E2E-20261127';
const failedCampaign = 'v2-adaptive-e2e-20261121030000';
const targetCampaign = 'v2-adaptive-e2e-20261127210000';
const region = 'us-east-1';
const table = 'adaptive-rho-dev-control-metadata';
const adaptiveTag = 'step14b-adaptive-host-bundled-sdk-guard-repair-20261127';
const reserved = 26_834_160, cap = 28_000_000;
const parent = 789_240, child = 167_000, remaining = cap - reserved - parent - child;
const finalizerVersion = 'TmJANTJErypiPNbrQnU7FwLodZuzViyw';
const read = (path: string) => readFileSync(join(root, path));
const json = (path: string) => JSON.parse(read(path).toString('utf8'));
const file = (path: string) => {
  const bytes = read(path);
  return {path, sha256: contentHash(bytes), bytes: bytes.length};
};
const save = (name: string, value: unknown) => {
  const path = join(out, name);
  writeFileSync(join(root, path), JSON.stringify(value, null, 2) + '\n', {flag:'wx', flush:true});
  return file(path);
};

async function main() {
  assert(!existsSync(join(root, out)));
  assert.equal(process.env.AWS_PROFILE, 'adaptive-rho-deploy');
  const packetRef = file(packetPath);
  const packet = parseResearchFastPathQualifiedPacket(json(packetPath));
  assert.equal(packet.context.campaignId, targetCampaign);
  const account = packet.context.account;
  const validator = json(packet.artifacts.validatorImageManifest.path);
  const repaired = json(`${repairedPackage}/package.json`);
  const image = json(`${repairedPackage}/image-build.json`)['containerimage.descriptor'];
  const originalHost = file(`${originalPackage}/host.cjs`);
  const newHost = file(`${repairedPackage}/host.cjs`);
  assert.equal(originalHost.sha256, 'sha256:31a85a485ff14482423d5dd4669f1796fefde5e1e38c29a0cda98f548f839350');
  assert.equal(newHost.sha256, repaired.hashes['host.cjs']);
  assert.deepEqual(qualifiedAdaptiveHostEvidence(packet), {
    hostCodeHash:newHost.sha256, hostRuntimeManifestHash:repaired.hashes['host-runtime.json'],
  });
  assert.equal(packet.adaptive?.platformImageDigest, image.digest);
  assert.equal(packet.adaptive?.watchdogImageDigest, image.digest);
  assert.equal(image.mediaType, 'application/vnd.oci.image.manifest.v1+json');
  assert.deepEqual(image.platform, {architecture:'amd64', os:'linux'});
  assert.equal(json(verification).status, 'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');
  assert.equal(validator.networkDisabledReplay, 'PASS');
  assert.equal(json(`${base}-materialization/binding-qualification.json`).status, 'PASS');
  assert.equal(json(priorStatus).status, 'FAILED');

  let awsCalls = 0;
  function aws(args: string[]) {
    awsCalls++;
    const result = execFileSync('aws', [...args,'--region',region,'--output','json','--no-cli-pager'], {
      encoding:'utf8', windowsHide:true, timeout:30_000, maxBuffer:4*1024*1024,
      stdio:['ignore','pipe','pipe'],
      env:{...process.env, AWS_MAX_ATTEMPTS:'1'},
    }).trim();
    // AWS CLI emits empty stdout for a successful GetItem with no attributes.
    if (!result && args[0] === 'dynamodb' && args[1] === 'get-item') return {};
    return JSON.parse(result);
  }
  function requireAbsent(args: string[], code: string) {
    assert.throws(() => aws(args), (e: unknown) =>
      e instanceof Error && String((e as Error & {stderr?: string}).stderr).includes(`(${code})`));
  }
  function get(pk: string, sk: string) {
    return aws(['dynamodb','get-item','--table-name',table,'--key',`pk={S=${pk}},sk={S=${sk}}`,'--consistent-read']).Item;
  }
  const caller = aws(['sts','get-caller-identity']);
  assert.equal(caller.Account, account);
  assert.match(caller.Arn, /assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const stacks = ['ControlPlane','ExecutionPlane'].map(s => `AdaptiveRhoPlatform-dev-${s}`);
  for (const stack of stacks) assert.equal(aws(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
  for (const state of ['RUNNING','PENDING']) {
    const tasks = aws(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',state]);
    assert.deepEqual(tasks.taskArns, []);
    assert(!tasks.nextToken);
  }
  const workflows = ['scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion','adaptive-controller'];
  for (const name of workflows) {
    const r = aws(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${name}`,'--status-filter','RUNNING']);
    assert.deepEqual(r.executions, []);
    assert(!r.nextToken);
  }
  const parentExecution = (campaign: string) =>
    `arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`;
  const terminal = aws(['stepfunctions','describe-execution','--execution-arn',parentExecution(failedCampaign)]);
  assert.equal(terminal.status,'FAILED');
  assert.equal(terminal.redriveCount ?? 0,0);
  requireAbsent(['stepfunctions','describe-execution','--execution-arn',parentExecution(targetCampaign)],'ExecutionDoesNotExist');
  const cancelled = get(`SCIENTIFIC_CAMPAIGN#${failedCampaign}`,'STATE');
  const canonical = cancelled.canonical.S;
  assert.equal(contentHash(Buffer.from(canonical)),cancelled.digest.S);
  assert.equal(cancelled.digest.S,'sha256:de4a42ba441439c79b5ce0e095dceaec84994ce567f3ac5d3cd88524b8204fb2');
  const attempts = JSON.parse(canonical).state;
  assert.equal(attempts.cancelled,true);
  assert.deepEqual(attempts.attempts.map((a: {stage: string; stopped: boolean}) => [a.stage,a.stopped]),
    ['generation','evaluation','training','selection'].map(stage => [stage,true]));
  for (const [pk, sk] of [
    [`SCIENTIFIC_CAMPAIGN#${targetCampaign}`,'STATE'], [`ADMISSION#${targetCampaign}`,'STATE'],
    [`SCIENTIFIC_VALIDATOR_GRANT#${targetCampaign}`,'VALIDATOR_GRANT'],
    [`SCIENTIFIC_OBSERVER_GRANT#${targetCampaign}`,'OBSERVER_GRANT'],
    [`SCIENTIFIC_LAUNCH_GRANT#${targetCampaign}`,'LAUNCH_GRANT'], [`SCIENTIFIC_UPSTREAM_RUNTIME#${targetCampaign}`,'BINDING'],
    [`SCIENTIFIC_CAMPAIGN#${failedCampaign}`,'ADAPTIVE_CONTROLLER_START'],
    [`SCIENTIFIC_CAMPAIGN#${failedCampaign}`,'STAGE_RESULT#execution'],
    [`SCIENTIFIC_CAMPAIGN#${failedCampaign}`,'STAGE_RESULT#reduction'],
  ]) assert.equal(get(pk,sk),undefined);
  const ledger = get('MONTH#2026-11','EXECUTION_RESERVATIONS');
  assert.equal(Number(ledger.reserved_micro_usd.N),reserved);
  assert.equal(Number(ledger.cap_micro_usd.N),cap);
  assert.equal(Number(get('EXECUTION_GLOBAL','CAPACITY').active.N),0);
  assert(remaining >= 0);
  const alarm = aws(['cloudwatch','describe-alarms','--alarm-names','adaptive-rho-dev-execution-watchdog-errors']);
  assert.equal(alarm.MetricAlarms[0]?.StateValue,'OK');
  const budgets = aws(['budgets','describe-budgets','--account-id',account]).Budgets.map((row: any) => ({
    name:row.BudgetName, period:row.TimeUnit, limitUsd:Number(row.BudgetLimit.Amount),
    actualUsd:Number(row.CalculatedSpend.ActualSpend.Amount),
  }));
  const accountBudget = budgets.find((b: {name: string}) => b.name === 'AdaptiveRhoPlatform-Monthly-20USD');
  const devBudget = budgets.find((b: {name: string}) => b.name === 'adaptive-rho-dev-monthly-5usd');
  assert.equal(devBudget?.limitUsd,15);
  for (const b of [accountBudget,devBudget]) {
    assert.equal(b?.period,'MONTHLY');
    assert(b.actualUsd + (parent + child)/1e6 <= b.limitUsd);
  }
  const daily = budgets.find((b: {name: string}) => b.name === 'My Budget');
  assert.equal(daily?.period,'DAILY');
  assert.equal(daily.limitUsd,1);
  const dailyMaximumActualMicroUsd = Math.round(daily.limitUsd * 1e6) - parent - child;
  const dailyBudget = {...daily, dailyMaximumActualMicroUsd,
    prospectiveMicroUsd:Math.round(daily.actualUsd * 1e6) + parent + child,
    hasHeadroom:Math.round(daily.actualUsd * 1e6) <= dailyMaximumActualMicroUsd};
  for (const tag of [adaptiveTag,validator.remoteTag]) requireAbsent(
    ['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageTag=${tag}`],'ImageNotFoundException');

  const finalizerHash = packet.artifacts.finalizerZip.sha256;
  const key = `scientific-v2/finalizer/${finalizerHash.slice(7)}.zip`;
  // Same existing CDK role as the exact no-write finalizer adoption path.
  const {Credentials:c} = aws(['sts','assume-role',
    '--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-${region}`,
    '--role-session-name','qualified-finalizer-preflight','--duration-seconds','900']);
  const s3 = new S3Client({region,maxAttempts:1,
    requestHandler:{connectionTimeout:3000,requestTimeout:30000},
    credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
  try {
    awsCalls++;
    const r = await s3.send(new GetObjectCommand({
      Bucket:`cdk-hnb659fds-assets-${account}-${region}`, Key:key, VersionId:finalizerVersion, ExpectedBucketOwner:account,
    }));
    const local = read(packet.artifacts.finalizerZip.path);
    assert.equal(r.VersionId,finalizerVersion);
    assert.equal(r.DeleteMarker ?? false,false);
    assert.equal(r.ContentLength,local.length);
    assert.equal(r.ServerSideEncryption,'aws:kms');
    assert.equal(contentHash(local),finalizerHash);
    assert(Buffer.from(await r.Body!.transformToByteArray()).equals(local));
  } finally {
    s3.destroy();
  }

  mkdirSync(join(root,out));
  const preflight = save('preflight.json', {status:'PASS_FOR_PROPOSAL_WITH_TARGET_ADAPTIVE_READ_GATE', capturedAt:new Date().toISOString(),
    packetSha256:packetRef.sha256, targetCampaign, targetScientificRecordsAbsent:true, runningEcsTasks:0, pendingEcsTasks:0,
    targetAdaptiveRecords:'UNVERIFIED_CAMPAIGN_SCOPED_READ_DENIED_PRE_RENEWAL',
    adaptiveAdmissionIdentityGuard:'TRANSACTIONAL_ATTRIBUTE_NOT_EXISTS_BEFORE_ADMISSION',
    runningWorkflows:0, checkedWorkflows:workflows, stacks, globalCapacity:0, watchdogAlarm:'OK', budgets,dailyBudget,
    ledger:{reserved,cap,parent,child,remaining,updateRequired:false}, absentImageTags:[adaptiveTag,validator.remoteTag],
    finalizer:{sha256:finalizerHash,versionId:finalizerVersion,encryption:'aws:kms',exactReadback:true}, awsCalls, awsWrites:0});
  const diagnostic = save('diagnostic.json', {
    campaign:failedCampaign, status:'FAILED', lambdaVersion:68, failureMarker:'LAUNCH_PARENT',
    parentStartCount:1, stoppedAttempts:4, adaptiveAdmissionAbsent:true, adaptiveControllerStartAbsent:true,
    pinnedOutputsVerified:{stages:['generation','evaluation','training','selection'], objects:287, bytes:2_544_166},
    historicalRowDigest:cancelled.digest.S, matchedCapsuleParentIdentity:true, liveGetItemSimulation:'allowed',
    cause:{code:'BUNDLED_SDK_COMMAND_NAME_MISMATCH', installedHost:originalHost.sha256, firstCommand:'GetCommand16',
      expectedName:'GetCommand', transportCalls:0, networkDisabledReplay:true, hostNode:'22.23.2'},
    repair:{allowBy:'EXACT_SDK_COMMAND_PROTOTYPE', hosts:['launch','completion','legacy-watchdog'],
      patchedBundle:newHost.sha256, patchedCommand:'GetCommand18', mockedSends:3}, awsWrites:0,
  });
  const inventory = save('source-inventory.json', {files:[...new Set([
    'infra/lib/adaptive-launch-host.ts', 'infra/lib/adaptive-completion-host.ts', 'infra/lib/adaptive-watchdog-host.ts',
    'infra/test/adaptive-host-bundled-sdk-boundaries.test.ts', 'infra/scripts/prepare-bundled-sdk-guard-e2e-proposal.ts',
    'infra/scripts/package-adaptive-host.ts', 'infra/scripts/verify-adaptive-host-package.ts',
    'infra/scripts/prepare-research-fast-path-qualified-packet.ts', 'infra/scripts/prepare-research-fast-path-local-qualification.ts',
    'infra/scripts/prepare-research-fast-path-validator-runtime-image.ts','containers/Dockerfile.adaptive-host',
    'infra/scripts/run-research-fast-path-qualified-e2e.ts','infra/scripts/run-research-fast-path-qualified-adaptive-binding.ts',
    'infra/scripts/run-research-fast-path-step5-deployment-stage.ts',
    diagnostic.path,preflight.path,packetPath,priorStatus,originalHost.path,newHost.path,fixture,
    `${repairedPackage}/package.json`,`${repairedPackage}/image-build.json`,verification,
    ...Object.values(packet.artifacts).map(x=>x.path),
    ...Object.values({routing:packet.sourceReceipt.routing,operator:packet.sourceReceipt.operatorPacket}).map(x=>x.path),
    ...['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
      'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly']
      .map(x=>`${sourcePolicyDir}/${x}.before.redacted.json`),
  ])].sort().map(file)});
  const proposal = save('proposal.json', {approvalId,status:'PROPOSED_NOT_AUTHORIZED',failedCampaign,targetCampaign,
    packet:packetRef,diagnostic,inventory,preflight,requiresExplicitApproval:true,executionAuthorized:false,
    qualification:{build:'PASS',focusedTests:29,infrastructureTests:2396,cdkSynth:'PASS',
      bundledLaunchCompletionAndWatchdogReplay:'PASS',networkDisabledExactPilotReplay:'PASS'},
    ledger:{reserved,cap,parent,child,remaining,updateMaximum:0}, awsBudgetUsd:15, dailyBudget,
    images:[{localTag:'adaptive-rho-adaptive-host:local-a8ccdd7b',remoteTag:adaptiveTag,digest:image.digest},
      {localTag:validator.localTag,remoteTag:validator.remoteTag,digest:validator.imageDigest}],
    finalizer:{publicationMaximum:0,adoption:'EXACT_NO_WRITE',key,sha256:finalizerHash,versionId:finalizerVersion},
    order:['fresh-read-only-preflight','campaign-scoped-policy-renewal','target-adaptive-identity-absence-readback',
      'exact-image-publications-and-readbacks','materialization',
      'validator','finalizer','companion','registered-hosts','remaining-workflows',
      'jit-window','adaptive-core','launch-capsule','adaptive-launch','parent','final-qualification','routing','operator','terminal-verification'],
    limits:{imagePublications:2,managedPolicyWrites:8,settingsPuts:7,scientificLaunchPlanPuts:1,launchCapsulePuts:1,
      stagedDeployments:8,templatePutsPerDeployment:1,createChangeSetsPerDeployment:1,executeChangeSetsPerDeployment:1,
      routingInserts:1,operatorMutations:4,parentStarts:1,leadSeconds:1200,runtimeSeconds:3600,
      approvalValiditySeconds:604800,minimumBeforeFirstPaidMutationSeconds:3000,minimumBeforeStartSeconds:3000,watchdogCalls:64,
      combinedReservationMicroUsd:999440,adaptiveChildMaximumMicroUsd:167000,maximumWorkers:2},
    gates:['fresh live state and prospective ledger/Budget check',
      'before any AWS mutation require observed daily account spend plus the reviewed parent and child reservations to fit within the existing daily budget',
      'exact image and host evidence',
      'strict two-view review before each execution','exact prior managed-policy readback and only scoped rebindings',
      'after scoped renewal require a consistently empty target adaptive campaign partition before image publication',
      'retain the existing atomic absence condition on the adaptive admission key',
      'dispatcher/observer transaction IAM simulations','inline-capsule and bridge readback',
      'exact S3 VersionId, shared rate ID, registration identity and workflow/function qualifiers',
      'semantic controller definition and exact dispatcher/adaptive-launch parent bindings','40/8 replay and watchdog alarm OK',
      'durable single-use intent before each mutation and exact readback'],
    forbidden:['historical redrive, refund, re-registration, restart, rewrite or deletion','extra campaign',
      'IAM action or resource expansion outside campaign rebinding','manual Lambda invocation','automatic mutation retries',
      'repeated StartExecution','budget/concurrency increase','ledger update'],
    uncertainOutcome:'READ_ONLY_RECONCILIATION', technicalOnly:true, awsWrites:0});
  const manifest = save('manifest.json', {approvalId,targetCampaign,proposalSha256:proposal.sha256,
    qualifiedPacketSha256:packetRef.sha256,sourceInventorySha256:inventory.sha256,
    diagnosticSha256:diagnostic.sha256,preflightSha256:preflight.sha256,
    repairedImageDigest:image.digest,validatorImageDigest:validator.imageDigest,
    requiresExplicitApproval:true,executionAuthorized:false,awsWrites:0});
  console.log(JSON.stringify({approvalId,manifest,proposal,packet:packetRef,inventory,diagnostic,preflight,
    repairedImageDigest:image.digest,validatorImageDigest:validator.imageDigest,budgets,dailyBudget,remaining,awsWrites:0},null,2));
}

main().catch(error=>{console.error(error);process.exitCode=1;});
