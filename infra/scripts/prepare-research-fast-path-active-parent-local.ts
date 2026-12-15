/** Read-only parent projection. Produces no AWS execution authority. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {planActiveParentDispatcherRenewalV2} from '../lib/scientific-active-parent-rebind-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(source,'step4-active-parent-local-proposal-20261011');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ControlPlane';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const completionPath=join(source,
  'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery/completion.json');
const completionBytes=readFileSync(completionPath);
assert.equal(sha(completionBytes),'sha256:fe992dbbb398d59eb441a3e480117b1dbae17a1536687e188d2d9eaec0f6c23f');
const completion=JSON.parse(completionBytes.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
const workPath=join(source,'step4-six-stage-execution-20261010/active-remaining-workflows/completion.json');
const workBytes=readFileSync(workPath);
assert.equal(sha(workBytes),'sha256:a670f7a5fb2186b943c4a43429a6cf98ddd37ef2ee676440b60ba8bd0a591819');
const diagnosticSha='sha256:1b4c4058c84b9424ffb9181302bd96420296de20880b5f83f91e1a4636a2e8ff';
const diagnosticPath=join(source,'step4-active-parent-routing-inspection-20261011',diagnosticSha.slice(7)+'.json');
assert.equal(sha(readFileSync(diagnosticPath)),diagnosticSha);
const diagnostic=JSON.parse(readFileSync(diagnosticPath,'utf8'));
assert.deepEqual(diagnostic.parentDispatcherReferences,{old:4,new:0,other:0});
assert.deepEqual(diagnostic.parentInvokeGrantReferences,{old:1,new:0});
assert.equal(diagnostic.routingRowPresent,false);
assert.equal(completion.qualifiedVersions.dispatcher,
  `arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:7`);
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,
      stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return JSON.parse(raw);
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-parent-local-plan','--duration-seconds','900']).Credentials;
assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,
  AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
const live=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
assert.equal(live.StackStatus,'UPDATE_COMPLETE');
const body=cli(['cloudformation','get-template','--stack-name',stack,
  '--template-stage','Original'],env).TemplateBody;
const before=typeof body==='string'?JSON.parse(body):body;
assert.equal(hash(before),diagnostic.templateSha256,'ControlPlane template changed');
const oldDispatcher=`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:6`;
const projection=planActiveParentDispatcherRenewalV2(before,hash(before),oldDispatcher,
  completion.qualifiedVersions.dispatcher);
assert.deepEqual(projection.modifiedLogicalIds,
  ['ScientificV2Workflow80641A01','ScientificV2RoleDefaultPolicy9858D04E']);
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const sourceFiles=['infra/lib/scientific-active-parent-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/scripts/prepare-research-fast-path-active-parent-local.ts',
  'infra/test/scientific-active-parent-rebind-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(p=>[p,sha(readFileSync(join(root,p)))]))};
const inventoryBytes=redact(inventory);
const projectedBytes=redact(projection.template);
assert(!projectedBytes.includes(account));
const packet={schemaVersion:'research-fast-path.active-parent-local-proposal.1',
  status:'PROPOSED_NOT_AUTHORIZED',approvalId:'RESEARCH-FAST-PATH-ACTIVE-PARENT-20261011',
  stack,region,sourceInventorySha256:sha(inventoryBytes),
  diagnosticEvidenceSha256:diagnosticSha,
  registeredHostsCompletionSha256:sha(completionBytes),
  remainingWorkflowsCompletionSha256:sha(workBytes),
  beforeTemplateSha256:projection.beforeTemplateHash,
  afterTemplateSha256:projection.afterTemplateHash,
  projectedTemplateSha256:sha(projectedBytes),
  oldDispatcherArn:oldDispatcher.replace(account,'<ACCOUNT_ID>'),
  newDispatcherArn:completion.qualifiedVersions.dispatcher.replace(account,'<ACCOUNT_ID>'),
  modifiedLogicalIds:projection.modifiedLogicalIds,
  dispatcherReferences:projection.dispatcherReferences,
  maximumFutureAwsWrites:{conditionalVersionedTemplatePutObject:1,CreateChangeSet:1,
    ExecuteChangeSet:1,allOtherWrites:0},
  requiredBeforeExecution:['durable single-shot transport','fresh read-only preflight',
    'strict both-view change-set review','separate exact user approval'],
  prohibited:['IAM changes outside exact parent invoke-policy template effect',
    'routing mutation','funding','registration','Fargate/workflow start',
    'change-set deletion','automatic retry'],executionAuthorized:false};
const packetBytes=redact(packet);
const manifest={schemaVersion:'research-fast-path.active-parent-local-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),
  sourceInventorySha256:sha(inventoryBytes),projectedTemplateSha256:sha(projectedBytes),
  executionAuthorized:false};
const manifestBytes=redact(manifest);
mkdirSync(out);
for(const [name,bytes] of [['projected-template.redacted.json',projectedBytes],
  ['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes]] as const)writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,beforeTemplateSha256:projection.beforeTemplateHash,
  afterTemplateSha256:projection.afterTemplateHash,sourceInventorySha256:sha(inventoryBytes),
  manifestSha256:sha(manifestBytes),packetSha256:sha(packetBytes),awsWrites:0}));
