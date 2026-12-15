/** Read-only, first-error-stop baseline for Option A. No deployment or launch.
 * Generated artifacts redact account IDs; template hashes refer to live bytes.
 * The snapshot is NOT a lock, permission simulation or financial approval. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

const directory = resolve(__dirname, '../../artifacts/step14b/adaptive-baseline-' + randomUUID());
mkdirSync(directory);
let account = '', operation = 'local', calls = 0;
const allowed = new Set([
 'sts:get-caller-identity', 'cloudformation:describe-stacks', 'cloudformation:get-template',
 'cloudformation:list-stack-resources', 'ecs:list-tasks', 'ecs:describe-task-definition',
 'stepfunctions:list-executions', 'stepfunctions:describe-state-machine',
 'events:describe-rule', 'events:list-targets-by-rule', 'cloudwatch:describe-alarms',
 'lambda:get-function-configuration', 'lambda:get-function-concurrency', 'lambda:get-policy',
 'iam:get-role', 'iam:list-role-policies', 'iam:get-role-policy', 'iam:list-attached-role-policies',
 'iam:get-policy', 'iam:get-policy-version', 'dynamodb:get-item',
]);
function save(name: string, value: unknown) {
 const raw = JSON.stringify(value, null, 2);
 writeFileSync(join(directory, name + '.json'), raw.replace(/\b[0-9]{12}\b/g, '<ACCOUNT_ID>'), {flag: 'wx'});
}
function read(args: string[]) {
 operation = args.slice(0, 2).join(':');
 assert(allowed.has(operation), 'not a reviewed read operation');
 assert(++calls <= 110, 'read inventory exceeds call bound');
 const raw = execFileSync('aws', [...args, '--profile', 'adaptive-rho-deploy', '--region', 'us-east-1',
  '--output', 'json', '--no-cli-pager'], {encoding: 'utf8', timeout: 30000, maxBuffer: 8e6,
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, AWS_MAX_ATTEMPTS: '1'}});
 return JSON.parse(raw);
}
try {
 assert.equal(process.argv.length, 2, 'no account IDs or arbitrary resource arguments');
 const identity = read(['sts', 'get-caller-identity']);
 account = identity.Account;
 assert.match(account, /^[0-9]{12}$/);
 assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 save('identity', identity);
 const startedAt = new Date().toISOString();
 const templates: Record<string, any> = {}, inventories: Record<string, any[]> = {};
 for (const suffix of ['ExecutionPlane', 'ControlPlane']) {
  const name = 'AdaptiveRhoPlatform-dev-' + suffix;
  const stack = read(['cloudformation', 'describe-stacks', '--stack-name', name]).Stacks[0];
  assert(['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.StackStatus), 'stack not stable');
  save(suffix + '-summary', stack);
  const response = read(['cloudformation', 'get-template', '--stack-name', name, '--template-stage', 'Original']);
  const template = typeof response.TemplateBody === 'string' ? JSON.parse(response.TemplateBody) : response.TemplateBody;
  assert(template.Resources);
  templates[suffix] = template;
  save(suffix + '-template', template);
  save(suffix + '-live-template-hash', {algorithm: 'sha256(JSON.stringify(parsed TemplateBody))',
   sha256: createHash('sha256').update(JSON.stringify(template)).digest('hex'),
   redactedArtifactIsNotDeployable: true});
  const inventory = read(['cloudformation', 'list-stack-resources', '--stack-name', name]).StackResourceSummaries;
  inventories[suffix] = inventory;
  save(suffix + '-resources', inventory);
  console.log(JSON.stringify({stack: name, status: stack.StackStatus, resources: inventory.length}));
 }
 for (const status of ['RUNNING', 'PENDING']) {
  const tasks = read(['ecs', 'list-tasks', '--cluster', 'adaptive-rho-dev-execution', '--desired-status', status]);
  save('ecs-' + status, tasks);
  assert.equal(tasks.taskArns.length, 0, 'active tasks; do not plan cutover');
 }
 const all = Object.values(inventories).flat();
 for (const entry of all.filter(r => r.ResourceType === 'AWS::StepFunctions::StateMachine')) {
  const arn = entry.PhysicalResourceId;
  assert(arn.startsWith(`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-`));
  const executions = read(['stepfunctions', 'list-executions', '--state-machine-arn', arn, '--status-filter', 'RUNNING']);
  save(entry.LogicalResourceId + '-running', executions);
  assert.equal(executions.executions.length, 0, 'active workflow; do not plan cutover');
  if (/ScientificV2Workflow|ScientificV2LaunchWorkflow|ScientificV2FinalizerCompanionWorkflow/.test(entry.LogicalResourceId)) {
   save(entry.LogicalResourceId + '-live', read(['stepfunctions', 'describe-state-machine', '--state-machine-arn', arn]));
  }
 }
 const rule = 'adaptive-rho-dev-execution-watchdog-tick';
 save('watchdog-rule', read(['events', 'describe-rule', '--name', rule]));
 save('watchdog-targets', read(['events', 'list-targets-by-rule', '--rule', rule]));
 save('watchdog-alarm', read(['cloudwatch', 'describe-alarms', '--alarm-names', 'adaptive-rho-dev-execution-watchdog-errors']));
 const fn = 'adaptive-rho-dev-execution-watchdog';
 save('watchdog-function', read(['lambda', 'get-function-configuration', '--function-name', fn]));
 save('watchdog-concurrency', read(['lambda', 'get-function-concurrency', '--function-name', fn]));
 save('watchdog-resource-policy', read(['lambda', 'get-policy', '--function-name', fn]));
 for (const role of ['adaptive-rho-dev-execution-watchdog', 'adaptive-rho-dev-scientific-execution-v2']) {
  save(role + '-role', read(['iam', 'get-role', '--role-name', role]));
  const names = read(['iam', 'list-role-policies', '--role-name', role]);
  save(role + '-inline-names', names);
  for (const name of names.PolicyNames) save(role + '-inline-' + name,
   read(['iam', 'get-role-policy', '--role-name', role, '--policy-name', name]));
  const attached = read(['iam', 'list-attached-role-policies', '--role-name', role]);
  save(role + '-attachments', attached);
  for (const p of attached.AttachedPolicies) {
   const meta = read(['iam', 'get-policy', '--policy-arn', p.PolicyArn]);
   save(role + '-' + p.PolicyName + '-metadata', meta);
   save(role + '-' + p.PolicyName + '-document', read(['iam', 'get-policy-version', '--policy-arn', p.PolicyArn,
    '--version-id', meta.Policy.DefaultVersionId]));
  }
 }
 const task = all.find(r => r.LogicalResourceId === 'ScientificV2ExecutionTask');
 assert(task);
 save('scientific-execution-task', read(['ecs', 'describe-task-definition', '--task-definition', task.PhysicalResourceId]));
 const summary = {startedAt, completedAt: new Date().toISOString(), calls, readOnly: true,
  stacks: Object.keys(templates), knownStateMachines: all.filter(r => r.ResourceType === 'AWS::StepFunctions::StateMachine').length,
  inspectedClusterIdle: true, inspectedWorkflowsIdle: true, atomicSnapshot: false,
  financialPreflightComplete: false, deploymentAuthorized: false, launchAuthorized: false};
 save('complete', summary);
 console.log(JSON.stringify({directory, ...summary}));
} catch (e: any) {
 const result = {operation, calls, error: e?.stderr?.toString() || e.message, stopped: true, readOnly: true};
 save('STOPPED', result);
 console.error(JSON.stringify({directory, ...result}).replace(/\b[0-9]{12}\b/g, '<ACCOUNT_ID>'));
 process.exitCode = 1;
}
