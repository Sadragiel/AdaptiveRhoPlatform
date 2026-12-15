/** Single-shot observer/launch workflow rebind; no workload start. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {planActiveRemainingScientificWorkflowsV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {reviewActiveScientificRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';

const mode=process.argv[2];
assert(['dry-run','publish','create','review','execute','verify',
  'recovery-dry-run','recovery-review','recovery-execute','recovery-verify'].includes(mode));
const recovery=mode.startsWith('recovery-');
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const historicalProposal=join(source,'step4-active-remaining-workflows-proposal-v3-20261010');
const proposal=join(source,recovery?'step4-active-remaining-workflows-review-only-recovery-20261011':
  'step4-active-remaining-workflows-proposal-v3-20261010');
const out=join(source,'step4-six-stage-execution-20261010/active-remaining-workflows');
const completionFile=join(source,
  'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery/completion.json');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const packetFile=join(proposal,'packet.json');
const packet=JSON.parse(readFileSync(packetFile,'utf8'));
assert.equal(packet.status,'PROPOSED_NOT_AUTHORIZED');
assert.equal(packet.phase,'active-remaining-workflows');
assert.equal(packet.campaign,'v2-adaptive-e2e-20261009125600');
assert.deepEqual(packet.maxAdditionalWrites,{conditionalTemplatePutObject:recovery?0:1,
  CreateChangeSet:recovery?0:1,ExecuteChangeSet:1,allOtherWrites:0});
if(['publish','create','execute','recovery-execute'].includes(mode))
  assert.equal(sha(readFileSync(packetFile)),process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_SHA256,
    'exact packet approval required');
const inventoryFile=join(proposal,'source-inventory.json');
assert.equal(sha(readFileSync(inventoryFile)),packet.sourceInventorySha256);
for(const [path,digest] of Object.entries(JSON.parse(readFileSync(inventoryFile,'utf8')).files))
  assert.equal(sha(readFileSync(join(root,path))),digest,`source drift: ${path}`);
assert.equal(sha(readFileSync(completionFile)),packet.registeredHostsCompletionSha256);
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const control='AdaptiveRhoPlatform-dev-ControlPlane',cluster='adaptive-rho-dev-execution';
const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
const unredact=(v:string)=>v.replaceAll('<ACCOUNT_ID>',account);
const load=(dir:string,name:string)=>JSON.parse(unredact(readFileSync(join(dir,name),'utf8')));
if(recovery){
  assert.equal(sha(readFileSync(join(historicalProposal,'packet.json'))),packet.historicalPacketSha256);
  for(const [name,digest] of [['publish-readback.json',packet.completedNoWriteAdoptions.templateReadbackSha256],
    ['create-ack.json',packet.completedNoWriteAdoptions.createAckSha256]] as const)
    assert.equal(sha(readFileSync(join(out,name))),digest,`historical ${name} changed`);
  const pub=load(out,'publish-readback.json'),created=load(out,'create-ack.json');
  assert.equal(pub.versionId,packet.completedNoWriteAdoptions.templateS3VersionId);
  assert.equal(pub.hash,packet.afterTemplateSha256);
  assert.equal(created.name,packet.changeSetName);
  assert.equal(created.templateHash,packet.afterTemplateSha256);
  const path=join(out,'diagnostic',packet.diagnosticEvidenceSha256.slice(7)+'.json');
  assert.equal(sha(readFileSync(path)),packet.diagnosticEvidenceSha256);
  const evidence=load(join(out,'diagnostic'),packet.diagnosticEvidenceSha256.slice(7)+'.json');
  assert.equal(evidence.changeSetId,created.changeSetId);
  assert.equal(evidence.beforeTemplateHash,packet.beforeTemplateSha256);
  assert.equal(evidence.proposedTemplateHash,packet.afterTemplateSha256);
  assert.deepEqual(evidence.passiveDependencies.map((x:any)=>[x.logicalId,x.semanticEquality,
    x.contextEqualityOutsideDefinition,x.definitionHasIntrinsic]),[
    ['AdaptiveControllerWorkflow',true,true,false],
    ['ScientificV2FinalizerCompanion',true,true,false]]);
}
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(name:string,value:unknown){
  mkdirSync(out,{recursive:true});const fd=openSync(join(out,name),'wx',0o600);
  try{writeSync(fd,scrub(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
}
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,
      stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return raw.trim()?JSON.parse(raw):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function assume(kind:'deploy-role'|'file-publishing-role'){
  const role=`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`;
  const c=op(['sts','assume-role','--role-arn',role,
    '--role-session-name','step4-remaining-workflows','--duration-seconds','900']).Credentials;
  assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
  return {env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,
    AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},
    credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,
      sessionToken:c.SessionToken}};
}
function template(name:string,env:NodeJS.ProcessEnv,changeSet?:string){
  const body=cli(['cloudformation','get-template','--stack-name',name,
    '--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;
  return typeof body==='string'?JSON.parse(body):body;
}
function projection(before:any){
  assert.equal(hash(before),packet.beforeTemplateSha256);
  const completed=load(join(source,
    'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery'),
    'completion.json');
  assert.equal(completed.templateHash,packet.beforeTemplateSha256);
  assert.equal(completed.qualifiedVersions.observer,unredact(packet.newArns.observer));
  assert.equal(completed.qualifiedVersions.controller,unredact(packet.newArns.controller));
  const p=planActiveRemainingScientificWorkflowsV2(before,packet.beforeTemplateSha256,
    'v2-adaptive-acceptance-20260917',packet.campaign,
    Object.fromEntries(Object.entries(packet.oldArns).map(([k,v])=>[k,unredact(String(v))])) as any,
    {observer:unredact(packet.newArns.observer),controller:unredact(packet.newArns.controller)},
    packet.newVersionLogicalIds);
  assert.equal(p.afterTemplateHash,packet.afterTemplateSha256);
  assert.deepEqual(p.modifiedWorkflowLogicalIds,packet.modifiedWorkflowLogicalIds);
  assert.deepEqual(p.retainedVersionReplacementLogicalIds,
    packet.retainedVersionReplacementLogicalIds);
  assert.deepEqual(p.template,load(historicalProposal,'projected-template.redacted.json'));
  assert.equal(packet.changeSetName,
    `research-fast-path-remaining-workflows-${p.afterTemplateHash.slice(7,23)}`);
  return p;
}
function fresh(expectedHash:string){
  const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);
  assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const deploy=assume('deploy-role');
  const execution=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
  const other=cli(['cloudformation','describe-stacks','--stack-name',control],deploy.env).Stacks[0];
  assert.equal(execution.StackStatus,'UPDATE_COMPLETE');assert.equal(other.StackStatus,'UPDATE_COMPLETE');
  assert.equal(execution.RoleARN,
    `arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const before=template(stack,deploy.env);assert.equal(hash(before),expectedHash,'ExecutionPlane drift');
  assert.equal(hash(template(control,deploy.env)),packet.otherStackTemplateSha256,'ControlPlane drift');
  for(const status of ['RUNNING','PENDING'])assert.deepEqual(
    op(['ecs','list-tasks','--cluster',cluster,'--desired-status',status]).taskArns,[]);
  for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion',
    'scientific-launch','scientific-observer','scientific-v2','experiment','control-smoke']){
    const arn=`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`;
    assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',arn,
      '--status-filter','RUNNING']).executions,[]);
  }
  const budgets=op(['budgets','describe-budgets','--account-id',account]).Budgets;
  for(const [name,limit] of [['AdaptiveRhoPlatform-Monthly-20USD',20],
    ['adaptive-rho-dev-monthly-5usd',8]] as const){
    const b=budgets.find((x:any)=>x.BudgetName===name);assert(b);
    assert.equal(Number(b.BudgetLimit.Amount),limit);
    assert(Number(b.CalculatedSpend.ActualSpend.Amount)<limit);
  }
  assert.equal(op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata',
    '--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${packet.campaign}`},sk:{S:'STATE'}}),
    '--consistent-read']).Item,undefined);
  if(expectedHash===packet.beforeTemplateSha256){
    for(const kind of ['observer','controller'] as const){
      const arn=unredact(packet.newArns[kind]);
      const found=op(['lambda','get-function','--function-name',arn]).Configuration;
      assert.equal(found.FunctionArn,arn);assert.equal(found.State,'Active');
      const id=`ScientificV2${kind[0].toUpperCase()+kind.slice(1)}Function`;
      assert.deepEqual(found.Environment.Variables,before.Resources[id].Properties.Environment.Variables);
      assert.equal(found.CodeSha256,before.Resources[packet.newVersionLogicalIds[kind]].Properties.CodeSha256);
    }
  }
  return {before,deploy,execution};
}
function views(p:any,env:NodeJS.ProcessEnv,name:string){
  const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,
    '--change-set-name',name,'--no-include-property-values'],env);
  const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,
    '--change-set-name',name,'--include-property-values'],env);
  const proposed=template(stack,env,name);assert.equal(hash(proposed),p.afterTemplateHash);
  return {standard,detailed,proposed};
}
async function main(){
  if(mode==='verify'||mode==='recovery-verify'){
    assert(existsSync(join(out,'execute-intent.json')),'no execute intent');
    const d=assume('deploy-role');
    const s=cli(['cloudformation','describe-stacks','--stack-name',stack],d.env).Stacks[0];
    const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],d.env).StackEvents;
    assert(!String(s.StackStatus).includes('ROLLBACK'));
    assert(!events.some((e:any)=>e.ClientRequestToken===packet.changeSetName&&
      String(e.ResourceStatus).includes('FAILED')));
    if(s.StackStatus==='UPDATE_IN_PROGRESS'){
      console.log(JSON.stringify({stage:packet.phase,status:s.StackStatus}));return;
    }
    assert.equal(s.StackStatus,'UPDATE_COMPLETE');
  }
  const verifying=mode==='verify'||mode==='recovery-verify';
  const f=fresh(verifying?packet.afterTemplateSha256:packet.beforeTemplateSha256);
  const baseline=verifying?load(out,'baseline.json'):f.before;
  const p=projection(baseline),name=packet.changeSetName,key=p.afterTemplateHash.slice(7)+'.json';
  if(mode==='dry-run'||mode==='recovery-dry-run'){
    console.log(JSON.stringify({stage:packet.phase,preflight:'PASS',before:packet.beforeTemplateSha256,
      after:p.afterTemplateHash,changeSet:name,awsWrites:0}));return;
  }
  if(mode==='publish'){
    assert(!existsSync(join(out,'publish-intent.json')),'prior publication intent; no retry');
    const body=Buffer.from(JSON.stringify(p.template));assert.equal(sha(body),p.afterTemplateHash);
    const pub=assume('file-publishing-role');
    const s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,
      requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
    try{
      save('baseline.json',f.before);
      save('publish-intent.json',{at:new Date().toISOString(),name,key,hash:p.afterTemplateHash,
        bytes:body.length});
      const ack=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,
        IfNoneMatch:'*',ExpectedBucketOwner:account,
        ChecksumSHA256:Buffer.from(p.afterTemplateHash.slice(7),'hex').toString('base64')}));
      assert(ack.VersionId&&ack.VersionId!=='null');
      save('publish-ack.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,
        hash:p.afterTemplateHash});
      const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:ack.VersionId,
        ExpectedBucketOwner:account}));
      assert.equal(got.VersionId,ack.VersionId);assert.equal(got.ContentLength,body.length);
      assert.equal(sha(Buffer.from(await got.Body!.transformToByteArray())),p.afterTemplateHash);
      save('publish-readback.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,
        hash:p.afterTemplateHash});
    }finally{s3.destroy();}
    console.log(JSON.stringify({stage:packet.phase,published:true,templateHash:p.afterTemplateHash}));return;
  }
  if(mode==='create'){
    assert(!existsSync(join(out,'create-intent.json')),'prior create intent; no retry');
    const pub=load(out,'publish-readback.json');assert.equal(pub.hash,p.afterTemplateHash);
    assert.equal(pub.key,key);assert(pub.versionId);
    save('create-intent.json',{at:new Date().toISOString(),name,versionId:pub.versionId,
      templateHash:p.afterTemplateHash,baselineHash:packet.beforeTemplateSha256});
    const s=f.execution;
    const ack=cli(['cloudformation','create-change-set','--stack-name',stack,
      '--change-set-name',name,'--change-set-type','UPDATE','--template-url',
      `https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(pub.versionId)}`,
      '--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
      ...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>
        `ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),
      ...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),
      ...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],f.deploy.env);
    save('create-ack.json',{at:new Date().toISOString(),name,changeSetId:ack.Id,
      stackId:ack.StackId,templateHash:p.afterTemplateHash});
    console.log(JSON.stringify({stage:packet.phase,created:true,changeSet:name}));return;
  }
  const created=load(out,'create-ack.json');assert.equal(created.name,name);
  assert.equal(created.templateHash,p.afterTemplateHash);
  if(mode==='review'||mode==='execute'||mode==='recovery-review'||mode==='recovery-execute'){
    const v=views(p,f.deploy.env,name);
    assert.equal(v.standard.ChangeSetId,created.changeSetId);
    assert.equal(v.detailed.ChangeSetId,created.changeSetId);
    const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,
      'active-remaining-workflows',v.standard,v.detailed,v.proposed);
    const review={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:packet.beforeTemplateSha256,afterTemplateHash:p.afterTemplateHash,
      standardViewHash:hash(v.standard),detailedViewHash:hash(v.detailed),reviewed};
    const reviewName=recovery?'recovery-review.json':'review.json';
    if(mode==='review'||mode==='recovery-review'){
      save(reviewName,review);console.log(JSON.stringify({stage:packet.phase,reviewPassed:true}));return;
    }
    const prior=load(out,reviewName);
    for(const field of ['name','changeSetId','beforeTemplateHash','afterTemplateHash',
      'standardViewHash','detailedViewHash'])
      assert.equal(review[field as keyof typeof review],prior[field],`review changed: ${field}`);
    assert(!existsSync(join(out,'execute-intent.json')),'prior execute intent; no retry');
    save('execute-intent.json',{at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:packet.beforeTemplateSha256,afterTemplateHash:p.afterTemplateHash,
      approvedPacketSha256:sha(readFileSync(packetFile))});
    cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,
      '--client-request-token',name],f.deploy.env);
    save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});
    console.log(JSON.stringify({stage:packet.phase,executionAccepted:true}));return;
  }
  assert(verifying);
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],
    f.deploy.env).StackResourceSummaries;
  const versions:Record<string,string>={};
  for(const [kind,id] of [['observer','ScientificV2ObserverWorkflowVersion'],
    ['launch','ScientificV2LaunchWorkflowVersion']] as const){
    const arn=resources.find((x:any)=>x.LogicalResourceId===id)?.PhysicalResourceId;
    assert.match(arn??'',new RegExp(`^arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*$`));
    const found=op(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);
    assert.equal(found.stateMachineArn,arn);assert.equal(found.status,'ACTIVE');
    const workflowId=kind==='observer'?'ScientificV2ObserverWorkflow':'ScientificV2LaunchWorkflow';
    assert.deepEqual(JSON.parse(found.definition),
      (p.template as any).Resources[workflowId].Properties.Definition);
    versions[kind]=arn;
  }
  save('completion.json',{at:new Date().toISOString(),stage:packet.phase,
    templateHash:p.afterTemplateHash,changeSetId:created.changeSetId,
    qualifiedVersions:versions,stackStatus:'UPDATE_COMPLETE',
    registeredHostsCompletionSha256:packet.registeredHostsCompletionSha256});
  console.log(JSON.stringify({stage:packet.phase,verified:true,qualifiedVersions:versions,
    templateHash:p.afterTemplateHash}));
}
main().catch((error:any)=>{console.error(scrub({stage:'active-remaining-workflows',mode,
  stopped:true,error:error?.stderr?.toString()??error?.message??String(error)}));
  process.exitCode=1;});
