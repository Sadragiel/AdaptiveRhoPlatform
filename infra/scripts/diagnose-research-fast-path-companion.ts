/** Read-only diagnosis of the existing active-companion change set. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1';
const stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const name='research-fast-path-companion-0eb2111559b09653';
const sha=(x:unknown)=>'sha256:'+createHash('sha256').update(JSON.stringify(x)).digest('hex');
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return JSON.parse(raw);
}
const operator=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=operator(['sts','get-caller-identity']);
assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=operator(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-companion-diagnostic','--duration-seconds','900']).Credentials;
assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,
  AWS_SESSION_TOKEN:c.SessionToken};
const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,
  '--change-set-name',name,'--no-include-property-values'],env);
const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,
  '--change-set-name',name,'--include-property-values'],env);
function template(changeSet?:string){
  const raw=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original',
    ...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;
  return typeof raw==='string'?JSON.parse(raw):raw;
}
const before=template(),after=template(name);
assert.equal(standard.ChangeSetId,detailed.ChangeSetId);
assert.equal(standard.Status,'CREATE_COMPLETE');assert.equal(detailed.Status,'CREATE_COMPLETE');
assert.equal(standard.ExecutionStatus,'AVAILABLE');assert.equal(detailed.ExecutionStatus,'AVAILABLE');
assert.equal(sha(before),'sha256:cd73328248effef4b06ba3cc7604e82501a15797249fcad8ec7dce143e8d9aa3');
assert.equal(sha(after),'sha256:0eb2111559b09653c54d1b29f64b3ed77058f8fd4b2f4915e8fe2a096ae8464f');
const id='AdaptiveControllerWorkflow';
const controller=detailed.Changes.find((x:any)=>x.ResourceChange?.LogicalResourceId===id)?.ResourceChange;
assert(controller,'controller effect absent from detailed view');
const beforeContext=JSON.parse(controller.BeforeContext),afterContext=JSON.parse(controller.AfterContext);
beforeContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
afterContext.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
const hasIntrinsic=(value:any):boolean=>value!==null&&typeof value==='object'&&
  Object.entries(value).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child));
const toEffect=(x:any)=>({logicalId:x.ResourceChange?.LogicalResourceId,
  type:x.ResourceChange?.ResourceType,action:x.ResourceChange?.Action,
  replacement:x.ResourceChange?.Replacement,scope:x.ResourceChange?.Scope,
  details:x.ResourceChange?.Details?.map((d:any)=>({target:d.Target,evaluation:d.Evaluation,
    changeSource:d.ChangeSource,causingEntity:d.CausingEntity}))});
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const evidence={schemaVersion:'research-fast-path.active-companion-diagnostic.1',
  at:new Date().toISOString(),stack,changeSetName:name,
  changeSetId:standard.ChangeSetId,beforeTemplateHash:sha(before),proposedTemplateHash:sha(after),
  controllerBeforeHash:sha(before.Resources[id]),controllerAfterHash:sha(after.Resources[id]),
  controllerSemanticEquality:JSON.stringify(before.Resources[id])===JSON.stringify(after.Resources[id]),
  controllerContextEqualityOutsideDefinition:JSON.stringify(beforeContext)===JSON.stringify(afterContext),
  controllerDefinitionHasIntrinsic:hasIntrinsic(after.Resources[id]?.Properties?.Definition),
  launchWorkflowSemanticEquality:JSON.stringify(before.Resources.ScientificV2LaunchWorkflow)===
    JSON.stringify(after.Resources.ScientificV2LaunchWorkflow),
  standard:standard.Changes.map(toEffect),detailed:detailed.Changes.map(toEffect)};
console.log(scrub(evidence));
