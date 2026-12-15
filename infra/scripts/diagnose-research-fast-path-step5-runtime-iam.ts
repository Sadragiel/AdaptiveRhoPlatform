/** Read-only diagnosis of the existing Step 5 runtime-IAM change set. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const name='research-fast-path-step5-runtime-iam-da6cc4549b9f8455';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(base,'step5-runtime-iam-amendment-proposal-20261011');
const stage=join(base,'step5-runtime-iam-amendment-execution-20261011');
const bytesHash=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const hydrate=(v:string)=>v.replaceAll('<ACCOUNT_ID>',account);
const packetBytes=readFileSync(join(proposal,'packet.json'));
assert.equal(bytesHash(packetBytes),'sha256:62c211862090552d31c0ec6e11a9aef3b3ed28555df945781f2f7577b98d1b09');
const packet=JSON.parse(packetBytes.toString('utf8'));
const created=JSON.parse(hydrate(readFileSync(join(stage,'create-ack.json'),'utf8')));
assert.equal(created.name,name);
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:120000,maxBuffer:64e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...env,AWS_MAX_ATTEMPTS:'1'}}).trim();
  return raw?JSON.parse(raw):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);
assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const credentials=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step5-runtime-iam-diagnostic','--duration-seconds','900']).Credentials;
assert(credentials.AccessKeyId&&credentials.SecretAccessKey&&credentials.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:credentials.AccessKeyId,
  AWS_SECRET_ACCESS_KEY:credentials.SecretAccessKey,AWS_SESSION_TOKEN:credentials.SessionToken};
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
assert.equal(standard.ChangeSetId,created.changeSetId);assert.equal(detailed.ChangeSetId,created.changeSetId);
assert.equal(standard.Status,'CREATE_COMPLETE');assert.equal(detailed.Status,'CREATE_COMPLETE');
assert.equal(standard.ExecutionStatus,'AVAILABLE');assert.equal(detailed.ExecutionStatus,'AVAILABLE');
assert(!standard.NextToken&&!detailed.NextToken);
assert.equal(hash(before),packet.baselineTemplateHash);assert.equal(hash(after),packet.proposedTemplateHash);
const id='AdaptiveControllerWorkflow';
const controller=detailed.Changes.find((x:any)=>x.ResourceChange?.LogicalResourceId===id)?.ResourceChange;
assert(controller,'controller effect absent from detailed view');
const context=(v:string)=>{const parsed=JSON.parse(v);assert(parsed?.Properties?.Definition);
  const definition=parsed.Properties.Definition;parsed.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
  return {normalized:parsed,definitionHash:hash(definition)};};
const beforeContext=context(controller.BeforeContext),afterContext=context(controller.AfterContext);
const effect=(x:any)=>({logicalId:x.ResourceChange?.LogicalResourceId,type:x.ResourceChange?.ResourceType,
  action:x.ResourceChange?.Action,replacement:x.ResourceChange?.Replacement,scope:x.ResourceChange?.Scope,
  details:x.ResourceChange?.Details?.map((d:any)=>({target:d.Target,evaluation:d.Evaluation,
    changeSource:d.ChangeSource,causingEntity:d.CausingEntity}))});
const evidence={schemaVersion:'research-fast-path.step5-runtime-iam-diagnostic.1',at:new Date().toISOString(),
  stack,changeSetName:name,changeSetId:created.changeSetId,packetHash:bytesHash(packetBytes),
  createAckHash:bytesHash(readFileSync(join(stage,'create-ack.json'))),
  beforeTemplateHash:hash(before),proposedTemplateHash:hash(after),
  controllerBeforeHash:hash(before.Resources[id]),controllerAfterHash:hash(after.Resources[id]),
  controllerSemanticEquality:JSON.stringify(before.Resources[id])===JSON.stringify(after.Resources[id]),
  controllerContextEqualityOutsideDefinition:JSON.stringify(beforeContext.normalized)===JSON.stringify(afterContext.normalized),
  controllerBeforeContextDefinitionHash:beforeContext.definitionHash,
  controllerAfterContextDefinitionHash:afterContext.definitionHash,
  standardViewHash:hash(standard),detailedViewHash:hash(detailed),
  standard:standard.Changes.map(effect),detailed:detailed.Changes.map(effect),awsWrites:0,changeSetExecuted:false};
const redacted=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
assert(!redacted.includes(account));
const fd=openSync(join(stage,'diagnostic.json'),'wx',0o600);
try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({diagnosticHash:bytesHash(redacted),
  controllerSemanticEquality:evidence.controllerSemanticEquality,
  controllerContextEqualityOutsideDefinition:evidence.controllerContextEqualityOutsideDefinition,
  standardEffects:evidence.standard.map((x:any)=>x.logicalId),
  detailedEffects:evidence.detailed.map((x:any)=>x.logicalId)}));
