/** Stage 2 of the approved six-stage scientific rebind. No previous stage is replayed.
 * Every mutation is single-shot with a durable local intent and exact packet approval. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {planActiveValidatorRenewalV2,planActiveFinalizerAfterValidatorV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {reviewActiveScientificRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';

const mode=process.argv[2];
assert(['dry-run','publish','create','diagnose','review','execute','verify',
  'recovery-review','recovery-execute','recovery-verify'].includes(mode),'unknown finalizer mode');
const recovery=mode.startsWith('recovery-');
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposalRoot=join(source,recovery?'step4-finalizer-review-only-recovery-20261010':
  'step4-finalizer-after-validator-proposal-20261010');
const out=join(source,'step4-six-stage-execution-20261010/active-finalizer-after-validator');
const predecessor=join(source,'step4-six-stage-execution-20261010/active-validator');
mkdirSync(out,{recursive:true});
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const packetFile=join(proposalRoot,'packet.json');
const packet=JSON.parse(readFileSync(packetFile,'utf8'));
assert.equal(packet.status,'PROPOSED_NOT_AUTHORIZED');
assert.equal(packet.phase,'active-finalizer-after-validator');
assert.equal(packet.campaign,'v2-adaptive-e2e-20261009125600');
assert.equal(packet.maxAdditionalWrites.conditionalTemplatePutObject,recovery?0:1);
assert.equal(packet.maxAdditionalWrites.CreateChangeSet,recovery?0:1);
assert.equal(packet.maxAdditionalWrites.ExecuteChangeSet,1);
assert.equal(packet.maxAdditionalWrites.allOtherWrites,0);
if(['publish','create','execute','recovery-execute'].includes(mode))
  assert.equal(sha(readFileSync(packetFile)),process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_SHA256,
    'separate exact packet approval required before AWS mutation');
const inventoryFile=join(proposalRoot,'source-inventory.json');
assert.equal(sha(readFileSync(inventoryFile)),packet.sourceInventorySha256);
const inventory=JSON.parse(readFileSync(inventoryFile,'utf8'));
for(const [path,digest] of Object.entries(inventory.files))
  if(!(mode==='diagnose'&&path==='infra/scripts/run-research-fast-path-finalizer-stage.ts'))
    assert.equal(sha(readFileSync(join(root,path))),digest,`source drift: ${path}`);
if(recovery){
  const exact=(name:string,digest:string)=>assert.equal(sha(readFileSync(join(out,name))),digest,
    `historical ${name} changed`);
  exact('publish-readback.json',packet.completedNoWriteAdoptions.templateReadbackReceiptSha256);
  exact('create-ack.json',packet.completedNoWriteAdoptions.createChangeSetAckSha256);
  exact('diagnostic.json',packet.diagnosticEvidenceSha256);
  assert.equal(packet.completedNoWriteAdoptions.templateS3VersionId,
    JSON.parse(readFileSync(join(out,'publish-readback.json'),'utf8')).versionId);
}
const previousCompletionFile=join(predecessor,'completion.json');
assert.equal(sha(readFileSync(previousCompletionFile)),packet.validatorCompletionReceiptSha256);
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/,'exact account must be supplied');
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const control='AdaptiveRhoPlatform-dev-ControlPlane',cluster='adaptive-rho-dev-execution';
const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
const firstHash='sha256:43e56828c3b6e3f10a946d5f914e2252abf8bc298adc1a3c409fe617449c4011';
const originalHash='sha256:2914b44e30f72de7c3e5ccb020a4364c6371bd000756c60b90c5ff272467eef1';
const scope='sha256:5a8a3a01529718126b7dc3e13d7a9f046a24b304f7c0077baa4f41a64706e764';
const image='sha256:7cbab365a8e6f5d1eed07b82fbada4ad79fe21e4be3284916f3b317defd04265';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const load=(name:string)=>JSON.parse(readFileSync(join(out,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
function save(name:string,v:unknown){const fd=openSync(join(out,name),'wx',0o600);
  try{writeSync(fd,scrub(v)+'\n');fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){const raw=execFileSync('aws',
  [...args,'--region',region,'--output','json','--no-cli-pager'],
  {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...env,AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function assumed(kind:'deploy-role'|'file-publishing-role'){
  const role=`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`;
  const c=op(['sts','assume-role','--role-arn',role,'--role-session-name','step4-finalizer',
    '--duration-seconds','900']).Credentials;
  assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
  return {env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,
    AWS_SESSION_TOKEN:c.SessionToken},credentials:{accessKeyId:c.AccessKeyId,
      secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};
}
function template(name:string,env:NodeJS.ProcessEnv,changeSet?:string){
  const body=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',
    ...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;
  return typeof body==='string'?JSON.parse(body):body;
}
function projection(before:any){
  const historical=JSON.parse(readFileSync(join(predecessor,'baseline.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
  assert.equal(hash(historical),originalHash);
  const first=planActiveValidatorRenewalV2(historical,originalHash,'v2-adaptive-acceptance-20260917',
    packet.campaign,scope,image);
  assert.equal(first.afterTemplateHash,firstHash);
  assert.equal(hash(before),first.afterTemplateHash);
  const completed=JSON.parse(readFileSync(previousCompletionFile,'utf8').replaceAll('<ACCOUNT_ID>',account));
  assert.equal(completed.templateHash,firstHash);
  assert.equal(completed.version,packet.validatorVersion);
  assert.equal(completed.imageDigest,image);assert.equal(completed.scopeHash,scope);
  const expectedArn=`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-validator:${completed.version}`;
  assert.equal(completed.qualifiedVersionArn,expectedArn);
  const p=planActiveFinalizerAfterValidatorV2(before,firstHash,'v2-adaptive-acceptance-20260917',
    packet.campaign,scope,image,expectedArn,first.addedVersionLogicalId);
  assert.equal(p.afterTemplateHash,packet.proposedTemplateSha256);
  assert.equal(p.addedVersionLogicalId,packet.addedRetainedVersionLogicalId);
  return p;
}
function fresh(expectedHash=firstHash){
  const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);
  assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const deploy=assumed('deploy-role');
  const executionStack=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
  const controlStack=cli(['cloudformation','describe-stacks','--stack-name',control],deploy.env).Stacks[0];
  assert.equal(executionStack.StackStatus,'UPDATE_COMPLETE');assert.equal(controlStack.StackStatus,'UPDATE_COMPLETE');
  assert.equal(executionStack.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const before=template(stack,deploy.env),other=template(control,deploy.env);
  assert.equal(hash(before),expectedHash,'ExecutionPlane drift');
  assert.equal(hash(other),'sha256:58957423030770655c9175bb9e134e980a5fa3d5e6395e7a551b15fe1f210445');
  for(const desired of ['RUNNING','PENDING'])
    assert.deepEqual(op(['ecs','list-tasks','--cluster',cluster,'--desired-status',desired]).taskArns,[]);
  for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion','scientific-launch',
    'scientific-observer','scientific-v2','experiment','control-smoke']){
    const arn=`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`;
    assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',arn,'--status-filter','RUNNING']).executions,[]);
  }
  const budgets=op(['budgets','describe-budgets','--account-id',account]).Budgets;
  for(const [name,limit] of [['AdaptiveRhoPlatform-Monthly-20USD',20],['adaptive-rho-dev-monthly-5usd',8]] as const){
    const b=budgets.find((x:any)=>x.BudgetName===name);assert(b);
    assert.equal(Number(b.BudgetLimit.Amount),limit);assert(Number(b.CalculatedSpend.ActualSpend.Amount)<limit);
  }
  const previous=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
    JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${packet.campaign}`},sk:{S:'STATE'}}),'--consistent-read']);
  assert.equal(previous.Item,undefined,'campaign already registered');
  const completed=JSON.parse(readFileSync(previousCompletionFile,'utf8').replaceAll('<ACCOUNT_ID>',account));
  const validator=op(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-validator',
    '--qualifier',completed.version]);
  assert.equal(validator.Configuration.FunctionArn,completed.qualifiedVersionArn);
  assert.equal(validator.Configuration.Version,completed.version);assert.equal(validator.Configuration.State,'Active');
  assert.equal(validator.Code.ResolvedImageUri,
    `${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${image}`);
  assert.deepEqual(validator.Configuration.Environment.Variables,
    before.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables);
  return {before,deploy,executionStack};
}
function views(p:any,env:NodeJS.ProcessEnv,name:string){
  const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,
    '--change-set-name',name,'--no-include-property-values'],env);
  assert.equal(standard.Status,'CREATE_COMPLETE');assert.equal(standard.ExecutionStatus,'AVAILABLE');
  const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,
    '--change-set-name',name,'--include-property-values'],env);
  const proposed=template(stack,env,name);assert.equal(hash(proposed),p.afterTemplateHash);
  return {standard,detailed,proposed};
}
async function main(){
  if(mode==='verify'||mode==='recovery-verify'){
    assert(existsSync(join(out,'execute-intent.json')),'no finalizer execution intent');
    const deploy=assumed('deploy-role');
    const state=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
    const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],deploy.env).StackEvents;
    assert(!String(state.StackStatus).includes('ROLLBACK'),'rollback detected');
    assert(!events.some((e:any)=>e.ClientRequestToken===packet.changeSetName&&
      String(e.ResourceStatus).includes('FAILED')),'stage failure');
    if(state.StackStatus==='UPDATE_IN_PROGRESS'){
      console.log(JSON.stringify({stage:packet.phase,status:'UPDATE_IN_PROGRESS',awsWrites:0}));return;
    }
    assert.equal(state.StackStatus,'UPDATE_COMPLETE');
  }
  const expected=(mode==='verify'||mode==='recovery-verify')?packet.proposedTemplateSha256:firstHash;
  const f=fresh(expected),historical=(mode==='verify'||mode==='recovery-verify')?load('baseline.json'):f.before;
  const p=projection(historical),name=`research-fast-path-finalizer-${p.afterTemplateHash.slice(7,23)}`;
  const key=p.afterTemplateHash.slice(7)+'.json';assert.equal(name,packet.changeSetName);
  if(mode==='dry-run'){
    console.log(JSON.stringify({stage:packet.phase,preflight:'PASS',before:firstHash,
      after:p.afterTemplateHash,changeSet:name,awsWrites:0}));return;
  }
  if(mode==='recovery-review'||mode==='recovery-execute'){
    const created=load('create-ack.json');assert.equal(created.name,name);
    assert.equal(created.templateHash,p.afterTemplateHash);
    const v=views(p,f.deploy.env,name);
    assert.equal(v.standard.ChangeSetId,created.changeSetId);
    assert.equal(v.detailed.ChangeSetId,created.changeSetId);
    const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,packet.phase,
      v.standard,v.detailed,v.proposed);
    const review={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:firstHash,afterTemplateHash:p.afterTemplateHash,
      standardViewHash:hash(v.standard),detailedViewHash:hash(v.detailed),reviewed};
    if(mode==='recovery-review'){
      save('recovery-review.json',review);
      console.log(JSON.stringify({stage:packet.phase,recoveryReview:'PASS',awsWrites:0}));return;
    }
    const previous=load('recovery-review.json');
    for(const field of ['name','changeSetId','beforeTemplateHash','afterTemplateHash','standardViewHash','detailedViewHash'])
      assert.equal(review[field as keyof typeof review],previous[field],`recovery review changed: ${field}`);
    assert(!existsSync(join(out,'execute-intent.json')),'prior execute intent; no retry');
    save('execute-intent.json',{at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:firstHash,afterTemplateHash:p.afterTemplateHash,
      approvedPacketSha256:sha(readFileSync(packetFile))});
    cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,
      '--client-request-token',name],f.deploy.env);
    save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});
    console.log(JSON.stringify({stage:packet.phase,executionAccepted:true}));return;
  }
  if(mode==='publish'){
    assert(!existsSync(join(out,'publish-intent.json')),'prior publication intent; no retry');
    const body=Buffer.from(JSON.stringify(p.template));assert.equal(sha(body),p.afterTemplateHash);
    const pub=assumed('file-publishing-role');
    const s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,
      requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
    try{
      save('baseline.json',f.before);
      save('publish-intent.json',{at:new Date().toISOString(),name,key,hash:p.afterTemplateHash,bytes:body.length});
      const ack=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',
        ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(p.afterTemplateHash.slice(7),'hex').toString('base64')}));
      assert(ack.VersionId&&ack.VersionId!=='null');
      save('publish-ack.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,hash:p.afterTemplateHash});
      const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:ack.VersionId,
        ExpectedBucketOwner:account}));
      assert.equal(got.VersionId,ack.VersionId);assert.equal(got.ContentLength,body.length);
      assert.equal(sha(Buffer.from(await got.Body!.transformToByteArray())),p.afterTemplateHash);
      save('publish-readback.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,hash:p.afterTemplateHash});
    }finally{s3.destroy();}
    console.log(JSON.stringify({stage:packet.phase,published:true,templateHash:p.afterTemplateHash}));return;
  }
  if(mode==='create'){
    assert(!existsSync(join(out,'create-intent.json')),'prior create intent; no retry');
    const published=load('publish-readback.json');assert.equal(published.hash,p.afterTemplateHash);
    assert.equal(published.key,key);assert(published.versionId);
    const s=f.executionStack;
    save('create-intent.json',{at:new Date().toISOString(),name,templateHash:p.afterTemplateHash,
      versionId:published.versionId,baselineHash:firstHash});
    const ack=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,
      '--change-set-type','UPDATE','--template-url',
      `https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(published.versionId)}`,
      '--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
      ...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),
      ...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),
      ...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],f.deploy.env);
    save('create-ack.json',{at:new Date().toISOString(),name,changeSetId:ack.Id,stackId:ack.StackId,
      templateHash:p.afterTemplateHash});
    console.log(JSON.stringify({stage:packet.phase,created:true,changeSet:name}));return;
  }
  const created=load('create-ack.json');assert.equal(created.name,name);
  assert.equal(created.templateHash,p.afterTemplateHash);
  if(mode==='diagnose'||mode==='review'||mode==='execute'){
    const v=views(p,f.deploy.env,name);
    assert.equal(v.standard.ChangeSetId,created.changeSetId);
    assert.equal(v.detailed.ChangeSetId,created.changeSetId);
    if(mode==='diagnose'){
      const ids=(view:any)=>view.Changes.map((x:any)=>x.ResourceChange?.LogicalResourceId).sort();
      const passive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
      const diagnostic={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
        baselineHash:hash(f.before),proposedHash:hash(v.proposed),
        standardIds:ids(v.standard),detailedIds:ids(v.detailed),
        passiveTemplateEqual:Object.fromEntries(passive.map(id=>[id,
          JSON.stringify(f.before.Resources[id])===JSON.stringify(v.proposed.Resources[id])])),
        standardPassive:v.standard.Changes.filter((x:any)=>passive.includes(x.ResourceChange?.LogicalResourceId)),
        detailedPassive:v.detailed.Changes.filter((x:any)=>passive.includes(x.ResourceChange?.LogicalResourceId)),
        controllerBefore:f.before.Resources.AdaptiveControllerWorkflow,
        controllerAfter:v.proposed.Resources.AdaptiveControllerWorkflow};
      save('diagnostic.json',diagnostic);
      console.log(JSON.stringify({stage:packet.phase,diagnostic:'SAVED',standardIds:diagnostic.standardIds,
        detailedIds:diagnostic.detailedIds,passiveTemplateEqual:diagnostic.passiveTemplateEqual,awsWrites:0}));return;
    }
    const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,packet.phase,
      v.standard,v.detailed,v.proposed);
    const review={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:firstHash,afterTemplateHash:p.afterTemplateHash,
      standardViewHash:hash(v.standard),detailedViewHash:hash(v.detailed),reviewed};
    if(mode==='review'){
      save('review.json',review);
      console.log(JSON.stringify({stage:packet.phase,reviewPassed:true,awsWrites:0}));return;
    }
    const previous=load('review.json');
    for(const field of ['name','changeSetId','beforeTemplateHash','afterTemplateHash','standardViewHash','detailedViewHash'])
      assert.equal(review[field as keyof typeof review],previous[field],`review changed: ${field}`);
    assert(!existsSync(join(out,'execute-intent.json')),'prior execute intent; no retry');
    save('execute-intent.json',{at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:firstHash,afterTemplateHash:p.afterTemplateHash,
      approvedPacketSha256:sha(readFileSync(packetFile))});
    cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,
      '--client-request-token',name],f.deploy.env);
    save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});
    console.log(JSON.stringify({stage:packet.phase,executionAccepted:true}));return;
  }
  assert(mode==='verify'||mode==='recovery-verify');
  const live=template(stack,f.deploy.env);assert.equal(hash(live),p.afterTemplateHash);
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],f.deploy.env).StackResourceSummaries;
  const arn=resources.find((x:any)=>x.LogicalResourceId===p.addedVersionLogicalId)?.PhysicalResourceId;
  assert.match(arn??'',new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-finalizer:[1-9][0-9]*$`));
  const version=arn.split(':').at(-1)!;
  const found=op(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-finalizer','--qualifier',version]);
  assert.equal(found.Configuration.FunctionArn,arn);assert.equal(found.Configuration.Version,version);
  assert.equal(found.Configuration.State,'Active');
  assert.deepEqual(found.Configuration.Environment.Variables,
    (p.template as any).Resources.ScientificV2FinalizerFunction.Properties.Environment.Variables);
  save('completion.json',{at:new Date().toISOString(),stage:packet.phase,templateHash:p.afterTemplateHash,
    changeSetId:created.changeSetId,qualifiedVersionArn:arn,version,stackStatus:'UPDATE_COMPLETE',
    validatorCompletionReceiptSha256:packet.validatorCompletionReceiptSha256});
  console.log(JSON.stringify({stage:packet.phase,verified:true,version,templateHash:p.afterTemplateHash}));
}
main().catch((error:any)=>{console.error(scrub({stage:'active-finalizer-after-validator',mode,stopped:true,
  error:error?.stderr?.toString()??error?.message??String(error)}));process.exitCode=1;});
