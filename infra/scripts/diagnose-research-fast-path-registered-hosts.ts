/** Read-only diagnosis of an unexecuted registered-hosts change set. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const stage=join(source,'step4-six-stage-execution-20261010/active-registered-hosts');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const name='research-fast-path-registered-hosts-11179412707239ef';
const sha=(v:unknown)=>'sha256:'+createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bytesSha=(v:Buffer)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const unredact=(v:string)=>v.replaceAll('<ACCOUNT_ID>',account);
const packetBytes=readFileSync(join(proposal,'packet.json'));
assert.equal(bytesSha(packetBytes),'sha256:12321fc79c24b47f6d88d0f2829e78432d33bade6aabcafea84ebd111c52e5ec');
const packet=JSON.parse(packetBytes.toString('utf8'));
assert.equal(packet.changeSetName,name);
const created=JSON.parse(unredact(readFileSync(join(stage,'create-ack.json'),'utf8')));
assert.equal(created.name,name);assert.equal(created.templateHash,packet.afterTemplateSha256);
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return JSON.parse(raw);
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);
assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-hosts-diagnostic','--duration-seconds','900']).Credentials;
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
assert.equal(standard.ChangeSetId,created.changeSetId);
assert.equal(detailed.ChangeSetId,created.changeSetId);
assert.equal(standard.Status,'CREATE_COMPLETE');assert.equal(detailed.Status,'CREATE_COMPLETE');
assert.equal(standard.ExecutionStatus,'AVAILABLE');assert.equal(detailed.ExecutionStatus,'AVAILABLE');
assert(!standard.NextToken&&!detailed.NextToken);
assert.equal(sha(before),packet.beforeTemplateSha256);
assert.equal(sha(after),packet.afterTemplateSha256);
const id='AdaptiveControllerWorkflow';
const controller=detailed.Changes.find((x:any)=>x.ResourceChange?.LogicalResourceId===id)?.ResourceChange;
assert(controller,'controller effect absent from detailed view');
const context=(v:string)=>{const parsed=JSON.parse(v);assert(parsed?.Properties?.Definition);
  const definition=parsed.Properties.Definition;
  parsed.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
  return {normalized:parsed,definitionHash:sha(definition)};};
const beforeContext=context(controller.BeforeContext),afterContext=context(controller.AfterContext);
const hasIntrinsic=(v:any):boolean=>v!==null&&typeof v==='object'&&
  Object.entries(v).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child));
const effect=(x:any)=>({logicalId:x.ResourceChange?.LogicalResourceId,
  type:x.ResourceChange?.ResourceType,action:x.ResourceChange?.Action,
  replacement:x.ResourceChange?.Replacement,scope:x.ResourceChange?.Scope,
  details:x.ResourceChange?.Details?.map((d:any)=>({target:d.Target,evaluation:d.Evaluation,
    changeSource:d.ChangeSource,causingEntity:d.CausingEntity}))});
const evidence={schemaVersion:'research-fast-path.active-registered-hosts-diagnostic.1',
  at:new Date().toISOString(),stack,changeSetName:name,changeSetId:created.changeSetId,
  packetSha256:bytesSha(packetBytes),createAckSha256:bytesSha(readFileSync(join(stage,'create-ack.json'))),
  beforeTemplateHash:sha(before),proposedTemplateHash:sha(after),
  controllerBeforeHash:sha(before.Resources[id]),controllerAfterHash:sha(after.Resources[id]),
  controllerSemanticEquality:JSON.stringify(before.Resources[id])===JSON.stringify(after.Resources[id]),
  controllerContextEqualityOutsideDefinition:JSON.stringify(beforeContext.normalized)===JSON.stringify(afterContext.normalized),
  controllerBeforeContextDefinitionHash:beforeContext.definitionHash,
  controllerAfterContextDefinitionHash:afterContext.definitionHash,
  controllerDefinitionHasIntrinsic:hasIntrinsic(after.Resources[id]?.Properties?.Definition),
  standardViewHash:sha(standard),detailedViewHash:sha(detailed),
  standard:standard.Changes.map(effect),detailed:detailed.Changes.map(effect),
  awsWrites:0,changeSetExecuted:false};
const redacted=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
assert(!redacted.includes(account));
const fd=openSync(join(stage,'diagnostic.json'),'wx',0o600);
try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({diagnosticSha256:bytesSha(Buffer.from(redacted)),
  controllerSemanticEquality:evidence.controllerSemanticEquality,
  controllerContextEqualityOutsideDefinition:evidence.controllerContextEqualityOutsideDefinition,
  controllerDefinitionHasIntrinsic:evidence.controllerDefinitionHasIntrinsic,
  standardEffects:evidence.standard.map((x:any)=>x.logicalId),detailedEffects:evidence.detailed.map((x:any)=>x.logicalId)}));
