/** Read-only diagnosis of the unexecuted observer/launch workflow change set. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(source,'step4-active-remaining-workflows-proposal-v3-20261010');
const stage=join(source,'step4-six-stage-execution-20261010/active-remaining-workflows');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const name='research-fast-path-remaining-workflows-af21bf6cf390aa64';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const packetBytes=readFileSync(join(proposal,'packet.json'));
assert.equal(sha(packetBytes),'sha256:34bc786798991f87ba994f418c125f6bc0ad938c33c1b4cfa8f986a6ba9bac48');
const packet=JSON.parse(packetBytes.toString('utf8'));
assert.equal(packet.changeSetName,name);
const ackBytes=readFileSync(join(stage,'create-ack.json'));
assert.equal(sha(ackBytes),'sha256:87de16ed5f0dfbef05ca09fc9fcc24f58ea01f3d0c834d0096d346c80d5cdfba');
const created=JSON.parse(ackBytes.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
assert.equal(created.name,name);assert.equal(created.templateHash,packet.afterTemplateSha256);
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,
      stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return JSON.parse(raw);
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);
assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-workflow-diagnostic','--duration-seconds','900']).Credentials;
assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,
  AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,
  '--change-set-name',name,'--no-include-property-values'],env);
const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,
  '--change-set-name',name,'--include-property-values'],env);
function template(changeSet?:string){
  const body=cli(['cloudformation','get-template','--stack-name',stack,
    '--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;
  return typeof body==='string'?JSON.parse(body):body;
}
const before=template(),after=template(name);
assert.equal(standard.ChangeSetId,created.changeSetId);
assert.equal(detailed.ChangeSetId,created.changeSetId);
for(const view of [standard,detailed]){
  assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');
  assert(!view.NextToken);
}
assert.equal(hash(before),packet.beforeTemplateSha256);
assert.equal(hash(after),packet.afterTemplateSha256);
const effect=(x:any)=>({logicalId:x.ResourceChange?.LogicalResourceId,
  type:x.ResourceChange?.ResourceType,action:x.ResourceChange?.Action,
  replacement:x.ResourceChange?.Replacement,scope:x.ResourceChange?.Scope,
  details:x.ResourceChange?.Details?.map((d:any)=>({target:d.Target,
    evaluation:d.Evaluation,changeSource:d.ChangeSource,causingEntity:d.CausingEntity}))});
const context=(raw?:string)=>{
  if(!raw)return null;
  const parsed=JSON.parse(raw);
  assert(parsed?.Properties?.Definition,'passive context missing Definition');
  const definitionHash=hash(parsed.Properties.Definition);
  parsed.Properties.Definition='<PASSIVE-DEFINITION-SIGNATURE>';
  return {normalized:parsed,definitionHash};
};
const hasIntrinsic=(v:any):boolean=>v!==null&&typeof v==='object'&&
  Object.entries(v).some(([key,child])=>key==='Ref'||key.startsWith('Fn::')||hasIntrinsic(child));
const passiveDependencies=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion']
  .map(id=>{
    const change=detailed.Changes.find((x:any)=>x.ResourceChange?.LogicalResourceId===id)?.ResourceChange;
    assert(change,`${id} effect absent from detailed view`);
    const oldContext=context(change.BeforeContext),newContext=context(change.AfterContext);
    return {logicalId:id,beforeHash:hash(before.Resources[id]),afterHash:hash(after.Resources[id]),
      semanticEquality:JSON.stringify(before.Resources[id])===JSON.stringify(after.Resources[id]),
      contextEqualityOutsideDefinition:oldContext&&newContext?
        JSON.stringify(oldContext.normalized)===JSON.stringify(newContext.normalized):null,
      beforeContextDefinitionHash:oldContext?.definitionHash??null,
      afterContextDefinitionHash:newContext?.definitionHash??null,
      definitionHasIntrinsic:hasIntrinsic(after.Resources[id]?.Properties?.Definition)};
  });
const evidence={schemaVersion:'research-fast-path.active-remaining-workflows-diagnostic.2',
  at:new Date().toISOString(),stack,changeSetName:name,changeSetId:created.changeSetId,
  packetSha256:sha(packetBytes),createAckSha256:sha(ackBytes),
  beforeTemplateHash:hash(before),proposedTemplateHash:hash(after),
  passiveDependencies,
  standardViewHash:hash(standard),detailedViewHash:hash(detailed),
  standard:standard.Changes.map(effect),detailed:detailed.Changes.map(effect),
  awsWrites:0,changeSetExecuted:false};
const redacted=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
assert(!redacted.includes(account));
const digest=sha(redacted);
const dir=join(stage,'diagnostic');mkdirSync(dir,{recursive:true});
const fd=openSync(join(dir,digest.slice(7)+'.json'),'wx',0o600);
try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({diagnosticSha256:digest,
  passiveDependencies:evidence.passiveDependencies,
  standardEffects:evidence.standard.map((x:any)=>x.logicalId),
  detailedEffects:evidence.detailed.map((x:any)=>x.logicalId),awsWrites:0}));
