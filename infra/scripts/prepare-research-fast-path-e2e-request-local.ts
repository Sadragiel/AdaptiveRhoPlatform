/** Local-only finalizer for simplified-plan Step 4. It creates the untimed
 * request B. Deadlines and rate expiry are deliberately materialized only
 * after approval and a fresh preflight, so power/approval delays cannot make
 * this request stale. No AWS client or mutation adapter is constructed here. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const base='artifacts/research-fast-path/20261009-simplified-path';
const out=join(root,base,'step4-complete-e2e-request-v3-20261011');
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const raw=(path:string)=>readFileSync(join(root,path));
const json=(path:string)=>JSON.parse(raw(path).toString('utf8'));
const canonical=(value:unknown)=>JSON.stringify(value)+'\n';
const accountPlaceholder='<ACCOUNT_ID>';
const campaign='v2-adaptive-e2e-20261009125600';
const configurationHash='sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e';

const paths={
  requestBuilder:'infra/scripts/prepare-research-fast-path-e2e-request-local.ts',
  requestTest:'infra/test/research-fast-path-e2e-request.test.ts',
  preparation:`${base}/step3-preparation-candidate-20261010.json`,
  launchPlan:`${base}/step4-launch-plan-20261010/launch-plan.redacted.json`,
  launchAck:`${base}/step4-launch-plan-20261010/publication-ack.json`,
  profile:`${base}/step4-active-registered-hosts-proposal-v3-20261010/profile.redacted.json`,
  registeredHosts:`${base}/step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery/completion.json`,
  remainingWorkflows:`${base}/step4-six-stage-execution-20261010/active-remaining-workflows/completion.json`,
  activeParent:`${base}/step4-six-stage-execution-20261010/active-parent/completion.json`,
  liveParentRouting:`${base}/step4-active-parent-routing-inspection-20261011/b0c5b784dbc58a513cb49ebff4b1f4bc9fb249cb0472fbd92fa66e812fd7a8c5.json`,
  capacityRepair:`${base}/step4-orphan-capacity-transaction-recovery-20261011/completion.json`,
  finalReadiness:`${base}/step4-final-readiness-20261011/46575f019896d11d498658552528d516bc282ceb377a67c43607ba68b404ea83.json`,
  readinessCode:'infra/scripts/verify-research-fast-path-step4-readiness.ts',
  capacityRepairCode:'infra/scripts/repair-research-fast-path-orphan-capacity.ts',
  routingCode:'infra/lib/research-fast-path-routing.ts',
  timingCode:'infra/lib/research-fast-path-timing.ts',
  operatorBridge:'infra/lib/research-fast-path-operator-bridge.ts',
  operatorCli:'infra/scripts/scientific-operator.ts',
  operatorSequence:'infra/lib/scientific-operator-sequence-v2.ts',
  operatorPreflight:'infra/lib/scientific-operator-preflight-v2.ts',
  operatorMutations:'infra/lib/scientific-operator-mutations-v2.ts',
  operatorVerification:'infra/lib/scientific-operator-verification-v2.ts',
  cost:'infra/lib/scientific-run-cost-v2.ts',
  routingSeal:'infra/lib/scientific-upstream-registration-v2.ts',
  routingRegistry:'infra/lib/scientific-upstream-registry-v2.ts',
};
const inventory=Object.fromEntries(Object.entries(paths).map(([name,path])=>[name,{path,sha256:sha(raw(path))}]));
const sourceInventoryHash=sha(canonical(inventory));

const preparation=json(paths.preparation),launch=json(paths.launchPlan),ack=json(paths.launchAck),
  profile=json(paths.profile),hosts=json(paths.registeredHosts),workflows=json(paths.remainingWorkflows),
  parent=json(paths.activeParent),live=json(paths.liveParentRouting),capacity=json(paths.capacityRepair),
  readiness=json(paths.finalReadiness);
assert.equal(sha(raw(paths.preparation)),'sha256:422a57ca21a6e5ca69aeaded13267185c6d792d9e14ec570df9771159ca0d0ce');
assert.equal(preparation.technicalCampaign,campaign);
assert.equal(launch.campaignId,campaign);assert.equal(launch.configurationHash,configurationHash);
assert.equal(profile.campaignId,campaign);assert.equal(profile.configurationHash,configurationHash);
assert.equal(ack.key,profile.plan.key);assert.equal(ack.versionId,profile.plan.version);
assert.equal(ack.sha256,profile.plan.sha256);assert.equal(ack.bytes,profile.plan.bytes);
assert.deepEqual(hosts.qualifiedVersions,{controller:`arn:aws:lambda:us-east-1:${accountPlaceholder}:function:adaptive-rho-dev-scientific-controller:6`,
  observer:`arn:aws:lambda:us-east-1:${accountPlaceholder}:function:adaptive-rho-dev-scientific-observer:5`,
  dispatcher:`arn:aws:lambda:us-east-1:${accountPlaceholder}:function:adaptive-rho-dev-scientific-dispatcher:7`});
assert.equal(workflows.qualifiedVersions.observer,`arn:aws:states:us-east-1:${accountPlaceholder}:stateMachine:adaptive-rho-dev-scientific-observer:5`);
assert.equal(workflows.qualifiedVersions.launch,`arn:aws:states:us-east-1:${accountPlaceholder}:stateMachine:adaptive-rho-dev-scientific-launch:6`);
assert.equal(parent.templateHash,'sha256:1829a9d7c65ac5776554e6d43ef4331c90cbd569e7e43334acded07a3c10ea5f');
assert.equal(live.routingRowPresent,false);assert.deepEqual(live.parentDispatcherReferences,{old:0,new:4,other:0});
assert.deepEqual(live.parentInvokeGrantReferences,{old:0,new:1});
assert.equal(inventory.capacityRepair.sha256,'sha256:e6520e75fd508c22b5b1cd6dccaeb89c770f513bcac262682c3bd8e128f4e4ae');
assert.equal(capacity.status,'COMPLETE');assert.equal(capacity.globalActiveBefore,1);assert.equal(capacity.globalActiveAfter,0);
assert.equal(capacity.historicalCampaignRowChanged,false);assert.equal(capacity.writes,1);assert.equal(capacity.strongReadback,true);
assert.equal(inventory.finalReadiness.sha256,'sha256:46575f019896d11d498658552528d516bc282ceb377a67c43607ba68b404ea83');
assert.equal(readiness.globalCapacityActive,0);assert.equal(readiness.routingWritten,false);
assert.equal(readiness.campaignRegistered,false);assert.equal(readiness.fundingWritten,false);assert.equal(readiness.workflowStarted,false);
assert.deepEqual(readiness.stacks.map((s:any)=>s.status),['UPDATE_COMPLETE','UPDATE_COMPLETE']);
assert.equal(readiness.monthly.withinCap,true);assert.equal(readiness.watchdog.ageSeconds<=90,true);

const request={
  schemaVersion:'research-fast-path.technical-e2e-request.1',status:'READY_FOR_APPROVAL_B',
  executionAuthorized:false,createdAt:new Date().toISOString(),region:'us-east-1',campaign,
  sourceInventoryHash,configurationHash,scopeHash:profile.scopeHash,
  preparationPlanSha256:inventory.preparation.sha256,
  immutableInputs:{launchPlan:{key:ack.key,versionId:ack.versionId,sha256:ack.sha256,bytes:ack.bytes},
    profileSha256:sha(raw(paths.profile)),registeredHostsCompletionSha256:inventory.registeredHosts.sha256,
    remainingWorkflowsCompletionSha256:inventory.remainingWorkflows.sha256,
    activeParentCompletionSha256:inventory.activeParent.sha256,
    liveParentRoutingEvidenceSha256:inventory.liveParentRouting.sha256,
    capacityRepairCompletionSha256:inventory.capacityRepair.sha256,
    finalReadinessEvidenceSha256:inventory.finalReadiness.sha256},
  deployedBindings:{validator:profile.validator.functionArn,finalizer:profile.completion.finalizerArn,
    companion:profile.completion.companionVersionArn,...hosts.qualifiedVersions,
    observerWorkflow:workflows.qualifiedVersions.observer,launchWorkflow:workflows.qualifiedVersions.launch,
    controlPlaneTemplateSha256:parent.templateHash},
  justInTimeMaterialization:{afterApprovalAndFreshPreflight:true,approvalDoesNotExpire:true,
    maximumServiceWindowSeconds:57600,minimumStartRemainingSeconds:28800,
    minimumBeforeEachWriteSeconds:1800,rateExpirySlackSeconds:3600,
    rateId:'aws-public-technical-e2e-rounded-upper',rates:{cpuMicroUsdPerSecond:12,
      memoryMicroUsdPerGiBSecond:2,ipv4MicroUsdPerSecond:2,lambdaMicroUsdPerGiBSecond:20,
      lambdaMicroUsdPerRequest:1,stepFunctionsMicroUsdPerTransition:25}},
  finalBindings:{capsulePublications:0,cloudFormationWrites:0,iamWrites:0,
    routing:{maximumWrites:1,mode:'conditional-insert-only',key:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}/BINDING`,
      condition:'attribute_not_exists(pk)',strongReadback:true,overwrite:false}},
  operator:{phases:['register','fund-validator-observer','fund-launch','start-parent'],
    maximumMutationCalls:4,workflowStarts:1,automaticRetries:false,redrive:false,
    executionName:campaign,maximumConcurrentWorkers:2,maximumTaskStarts:8,
    maximumExecutionStarts:3,taskDeadlineSeconds:420},
  budget:{combinedInternalReservationMicroUsd:999440,parentMaximumMicroUsd:832440,
    adaptiveChildMaximumMicroUsd:167000,observerAvailableMicroUsd:160000,
    otherServicesMicroUsd:419000,remainingServicesMicroUsd:559000,
    invoiceCeilingGuaranteed:false,freshBudgetAndMonthlyLedgerRequired:true},
  preflight:['exact deployment identity and live template hashes','qualified Lambda/workflow states and configuration',
    'version-pinned launch plan/settings/images/task definitions','idle ECS and Step Functions',
    'campaign/grants/routing absent','watchdog health and stop rights','AWS Budgets and monthly reservation headroom',
    'campaign-scoped IAM simulations and result-read access'],
  executionOrder:['fresh read-only preflight','materialize one finite window and exact routing/operator bytes',
    'conditional routing insert and strong readback','register once','fund validator/observer once',
    'fund launch once','start parent once','monitor to terminal state','verify all six versioned outputs and safe closure'],
  resultVerification:{parentMustSucceed:true,stages:['generation','evaluation','training','selection','execution','reduction'],
    verifyVersionedManifestsAndObjects:true,verifyConfigurationAndDependencyAncestry:true,
    verifyWorkerCap:true,verifyNoRunningTasksOrExecutions:true,dissertationEvidence:false},
  emergencyStop:{campaignScoped:true,noRefund:true,noReplacementRun:true,
    procedure:['persist cancel intent','conditionally cancel exact campaign ledger','stop exact running parent execution',
      'let deployed watchdog stop campaign tasks','read back cancellation, terminal execution/tasks and unchanged reservation']},
  stopOn:['AccessDenied','deployment or identity drift','active foreign workload','budget mismatch','unhealthy watchdog',
    'uncertain mutation outcome','insufficient time','unexpected existing campaign/grant/routing','failed result integrity'],
  excluded:['IAM changes','CloudFormation writes','capsule publication','additional campaign','manual Lambda invocation',
    'automatic retry','workflow redrive','research campaign start'],
};
const requestRaw=canonical(request),requestHash=sha(requestRaw);
mkdirSync(out,{recursive:false});
writeFileSync(join(out,'source-inventory.json'),canonical(inventory),{flag:'wx'});
writeFileSync(join(out,'request-b.json'),requestRaw,{flag:'wx'});
const approval=`Погоджую technical E2E request \`artifacts/research-fast-path/20261009-simplified-path/step4-complete-e2e-request-v3-20261011/request-b.json\`, SHA-256 \`${requestHash}\`, campaign \`${campaign}\`. Після fresh credentials/budget/workload/deployment preflight дозволяю just-in-time матеріалізувати описане finite service window, виконати максимум один conditional insert-only routing write, одну registration, два funding calls і рівно один parent workflow start. Combined internal reservation ≤999440 microUSD, adaptive child ≤167000, workers одночасно ≤2, task starts ≤8, execution starts ≤3, task deadline 420 секунд. Дозволяю monitoring, result verification і описаний campaign-scoped emergency stop. Без CloudFormation/capsule/IAM writes, повторного start/redrive, додаткової campaign або автоматичних повторів. При невизначеному mutation — лише read-only reconciliation. Основне дослідження не запускати; цей E2E не є dissertation evidence.\n`;
writeFileSync(join(out,'APPROVAL-B.md'),approval,{flag:'wx'});
console.log(JSON.stringify({status:'STEP4_REQUEST_B_READY',directory:out,requestHash,sourceInventoryHash},null,2));
