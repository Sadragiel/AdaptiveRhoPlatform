/** Read-only inventory and local projection. Never creates a change set. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { planScientificPilotRetainV2, verifyScientificPilotRetainedCodeV2 } from '../lib/scientific-pilot-retain-compaction-v2.js';

const exec = promisify(execFile);
const root = resolve(__dirname, '../..');
const output = process.argv[2] ?? join(root, 'artifacts/research-to-report/20261204-pilot-v1/commissioning-live-retain-preview-v2.json');
const stageList = process.argv[3];
assert(process.argv.length <= 4, 'usage: inspect-scientific-pilot-retain-v2 [output.json [staged-execution-templates.json]]');
const checkpoint = join(root, 'artifacts/research-to-report/20261204-pilot-v1/checkpoint-06.json');
const hash = (data: unknown) => contentHash(Buffer.from(JSON.stringify(data)));
const region = 'us-east-1';
const plane = 'AdaptiveRhoPlatform-dev-ExecutionPlane', control = 'AdaptiveRhoPlatform-dev-ControlPlane';

async function read(args: string[]) {
  const {stdout} = await exec('aws', [...args, '--region', region, '--profile', 'adaptive-rho-deploy', '--output', 'json', '--no-cli-pager'],
    { encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
      env: {...process.env, AWS_MAX_ATTEMPTS: '1'} });
  return JSON.parse(stdout);
}
async function template(stack: string, view: 'Original' | 'Processed') {
  const body = (await read(['cloudformation','get-template','--stack-name',stack,'--template-stage',view])).TemplateBody;
  return typeof body === 'string' ? JSON.parse(body) : body;
}
async function idle(account: string) {
  const flows = ['scientific-v2','scientific-observer','scientific-launch','scientific-finalizer-companion','adaptive-controller'];
  const arns = flows.map(flow => 'arn:aws:states:us-east-1:'+account+':stateMachine:adaptive-rho-dev-'+flow);
  const [scans, works, cap] = await Promise.all([
    Promise.all(['RUNNING','PENDING'].map(state => read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',state]))),
    Promise.all(arns.map(arn => read(['stepfunctions','list-executions','--state-machine-arn',arn,'--status-filter','RUNNING']))),
    read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
      JSON.stringify({pk:{S:'EXECUTION_GLOBAL'},sk:{S:'CAPACITY'}}),'--consistent-read']),
  ]);
  assert(scans.every(s => s.taskArns.length === 0),'ECS workload still active');
  assert(works.every(w => w.executions.length === 0),'Step Functions workload still active');
  assert.equal(cap.Item?.active?.N,'0','capacity must be verified released');
  return arns;
}
async function main() {
  const identity = await read(['sts','get-caller-identity']);
  const account=identity.Account;
  assert.match(account,/^[0-9]{12}$/);
  assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const arns=await idle(account);
  const [before, processed, controlBefore, controlProcessed, stack, summaries, definitions, schedule] = await Promise.all([
    template(plane,'Original'),template(plane,'Processed'), template(control,'Original'),template(control,'Processed'),
    Promise.all([plane,control].map(name=>read(['cloudformation','describe-stacks','--stack-name',name,'--query','Stacks[0].StackStatus']))),
    read(['cloudformation','list-stack-resources','--stack-name',plane]),
    Promise.all(arns.map(arn=>read(['stepfunctions','describe-state-machine','--state-machine-arn',arn]))),
    read(['events','list-targets-by-rule','--rule','adaptive-rho-dev-execution-watchdog-tick']),
  ]);
  assert.deepEqual(stack,['UPDATE_COMPLETE','UPDATE_COMPLETE']);
  assert.equal(Object.keys(before.Resources).length, summaries.StackResourceSummaries.length,'stack and template disagree on active resources');
  assert(definitions.every(d=>d.status==='ACTIVE'));
  assert.equal(schedule.Targets.length,1,'watchdog target missing or ambiguous');
  const staged = stageList === undefined ? undefined : JSON.parse(readFileSync(stageList,'utf8'));
  if (stageList !== undefined) {
    assert(staged && typeof staged === 'object' && !Array.isArray(staged), 'invalid staged template inventory');
    assert.equal(staged.baselineHash, hash(before), 'staged templates do not match the live ExecutionPlane');
    assert(Array.isArray(staged.templates) && staged.templates.length > 0, 'staged templates missing');
  }
  const projection = planScientificPilotRetainV2({account, expectedTemplateHash:hash(before),execution:before,
    stagedExecutionTemplates:staged?.templates, control:[controlBefore,controlProcessed],
    liveRuntimeReferences:[processed.Resources ? {
      // The processed plane repeats all resource IDs. Active references in
      // it are inspected independently of the candidate definitions below.
      ...processed,Resources:Object.fromEntries(Object.entries(processed.Resources)
        .filter(([,value]:[string,any])=>value.Type!=='AWS::Lambda::Version')),
    } : processed, ...definitions.map(d=>JSON.parse(d.definition)),schedule],
    stackVersions:summaries.StackResourceSummaries.map((r:any)=>({logicalId:r.LogicalResourceId,arn:r.PhysicalResourceId,status:r.ResourceStatus}))});
  const receipts=[];
  // A bounded subset of qualified versions. The runner repeats these exact
  // readbacks after any future change. No ARN is deleted or re-published.
  for(let index=0;index<projection.removals.length;index+=3) {
    receipts.push(...await Promise.all(projection.removals.slice(index,index+3).map(async({arn})=>{
      const c=await read(['lambda','get-function-configuration','--function-name',arn,
        '--query','{FunctionArn:FunctionArn,CodeSha256:CodeSha256,Version:Version}']);
      return {arn:c.FunctionArn,codeSha256:c.CodeSha256,version:c.Version};
    })));
  }
  const retainedRemovals=verifyScientificPilotRetainedCodeV2(projection,receipts);
  await idle(account);
  assert.equal(hash(await template(plane,'Original')),projection.baselineHash,'ExecutionPlane changed during capture');
  assert.equal(hash(await template(control,'Original')),hash(controlBefore),'ControlPlane changed during capture');
  const evidence = {
    schema:'scientific-pilot-retain-preview.2',observedAt:new Date().toISOString(),stack:plane,
    checkpointSha256:contentHash(readFileSync(checkpoint)), baselineResources:projection.before,projectedResources:projection.after,
    additions:projection.plannedVersionAdditions,completeRolloutResources:projection.highestProjectedCount,
    countBasis:projection.stagedTargets ? 'exact-staged-templates' : 'upper-bound-preview',
    stageCounts:projection.stagedTargets?.map(({resourceCount,sha256})=>({resourceCount,sha256})),
    expectedLiveTemplateHash:projection.baselineHash,expectedCompactionTemplateHash:projection.afterHash,
    processedExecutionTemplateHash:hash(processed),controlTemplateHash:hash(controlBefore),
    runtimeReferences:definitions.map(d=>({arn:d.stateMachineArn,definitionHash:hash(JSON.parse(d.definition))})),
    workspaceIdle:true,retainedRemovals,watchdogTargets:schedule.Targets.map((t:any)=>t.Arn),
    changeSetsCreated:0,viewsReviewed:false,deploymentAuthorized:false,awsWrites:0,
  };
  const sanitized=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
  writeFileSync(output,sanitized,{flag:'wx',flush:true});
  console.log(JSON.stringify({before:projection.before,after:projection.after,retained:retainedRemovals.length,
    completeRolloutResources:evidence.completeRolloutResources,evidenceHash:contentHash(Buffer.from(sanitized)),awsWrites:0}));
}
main().catch(e=>{console.error((e instanceof Error ? e.message : String(e)).split('\n')[0]);process.exitCode=1;});
