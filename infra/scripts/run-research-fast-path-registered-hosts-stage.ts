/** Single-shot stage four. Every mutation has an exclusive durable intent. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,openSync,readFileSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {planActiveRegisteredHostsAfterCompanionV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {reviewActiveScientificRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';

const mode=process.argv[2];
assert(['dry-run','publish','create','review','execute','verify',
  'recovery-dry-run','recovery-review','recovery-execute','recovery-verify',
  'rollback-dry-run','rollback-create','rollback-review','rollback-execute',
  'rollback-verify'].includes(mode));
const recovery=mode.startsWith('recovery-');
const rollback=mode.startsWith('rollback-');
const root=resolve(__dirname,'../..'),source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const historicalProposal=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const proposal=join(source,rollback?'step4-active-registered-hosts-rollback-recovery-20261010':
  recovery?'step4-active-registered-hosts-review-only-recovery-20261010':
    'step4-active-registered-hosts-proposal-v3-20261010');
const historicalStage=join(source,'step4-six-stage-execution-20261010/active-registered-hosts');
const out=rollback?join(source,'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery'):
  historicalStage;
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const control='AdaptiveRhoPlatform-dev-ControlPlane',cluster='adaptive-rho-dev-execution';
const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
const packetFile=join(proposal,'packet.json'),packet=JSON.parse(readFileSync(packetFile,'utf8'));
assert.equal(packet.status,'PROPOSED_NOT_AUTHORIZED');
assert.equal(packet.phase,'active-registered-hosts');
assert.deepEqual(packet.maxAdditionalWrites,{conditionalTemplatePutObject:recovery||rollback?0:1,
  CreateChangeSet:recovery?0:1,ExecuteChangeSet:1,allOtherWrites:0});
if(['publish','create','execute','recovery-execute','rollback-create','rollback-execute'].includes(mode))
  assert.equal(sha(readFileSync(packetFile)),process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_SHA256,
    'exact packet approval required');
const invFile=join(proposal,'source-inventory.json');
assert.equal(sha(readFileSync(invFile)),packet.sourceInventorySha256);
for(const [path,digest] of Object.entries(JSON.parse(readFileSync(invFile,'utf8')).files))
  assert.equal(sha(readFileSync(join(root,path))),digest,`source drift: ${path}`);
const prior=join(source,'step4-six-stage-execution-20261010');
const unredact=(v:string)=>v.replaceAll('<ACCOUNT_ID>',account);
const load=(dir:string,name:string)=>JSON.parse(unredact(readFileSync(join(dir,name),'utf8')));
for(const [stage,digest] of [['active-validator',packet.validatorCompletionReceiptSha256],
  ['active-finalizer-after-validator',packet.finalizerCompletionReceiptSha256],
  ['active-companion',packet.companionCompletionReceiptSha256]] as const)
  assert.equal(sha(readFileSync(join(prior,stage,'completion.json'))),digest,`${stage} receipt changed`);
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
if(recovery){
  assert.equal(sha(readFileSync(join(historicalProposal,'packet.json'))),packet.historicalPacketSha256);
  for(const [name,digest] of [['publish-readback.json',packet.completedNoWriteAdoptions.templateReadbackSha256],
    ['create-ack.json',packet.completedNoWriteAdoptions.createAckSha256],
    ['diagnostic.json',packet.diagnosticEvidenceSha256]] as const)
    assert.equal(sha(readFileSync(join(out,name))),digest,`historical ${name} changed`);
  assert.equal(load(out,'publish-readback.json').versionId,
    packet.completedNoWriteAdoptions.templateS3VersionId);
}
if(rollback){
  assert.equal(packet.historicalPacketSha256,
    sha(readFileSync(join(historicalProposal,'packet.json'))));
  assert.equal(packet.rollbackDiagnosticSha256,
    sha(readFileSync(join(historicalStage,'rollback-diagnostic',
      '935d675edb535919ec87d14ee8b5e0bd6b4de3c1a01f491efb93b4c44de75a54.json'))));
  assert.equal(packet.historicalExecuteIntentSha256,
    sha(readFileSync(join(historicalStage,'execute-intent.json'))));
  assert.equal(packet.historicalExecuteAckSha256,
    sha(readFileSync(join(historicalStage,'execute-ack.json'))));
  assert.equal(packet.publishedTemplateReceiptSha256,
    sha(readFileSync(join(historicalStage,'publish-readback.json'))));
  assert.equal(packet.iamReadbackSha256,
    sha(readFileSync(join(source,'step4-cfn-controller-zip-iam-readback-20261010.json'))));
  const diag=load(join(historicalStage,'rollback-diagnostic'),'935d675edb535919ec87d14ee8b5e0bd6b4de3c1a01f491efb93b4c44de75a54.json');
  assert.equal(diag.stackStatus,'UPDATE_ROLLBACK_COMPLETE');
  assert.equal(diag.liveTemplateSha256,packet.beforeTemplateSha256);
  assert.equal(diag.liveTemplateMatchesBaseline,true);
  const oldPacket=load(historicalProposal,'packet.json');
  assert.equal(oldPacket.changeSetName,packet.failedChangeSetName);
  assert.notEqual(packet.changeSetName,packet.failedChangeSetName);
  assert.equal(packet.changeSetName,
    `research-fast-path-registered-hosts-recovery-${packet.afterTemplateSha256.slice(7,23)}`);
  const pub=load(historicalStage,'publish-readback.json');
  assert.equal(pub.hash,packet.afterTemplateSha256);
  assert.equal(pub.versionId,packet.templateS3VersionId);
}
function save(name:string,v:unknown){mkdirSync(out,{recursive:true});const fd=openSync(join(out,name),'wx',0o600);
  try{writeSync(fd,scrub(v)+'\n');fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){const raw=execFileSync('aws',
  [...args,'--region',region,'--output','json','--no-cli-pager'],
  {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...env,AWS_MAX_ATTEMPTS:'1'}});return raw.trim()?JSON.parse(raw):{};}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function assume(kind:'deploy-role'|'file-publishing-role'){
  const role=`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`;
  const c=op(['sts','assume-role','--role-arn',role,'--role-session-name','step4-registered-hosts',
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
const profile=load(historicalProposal,'profile.redacted.json');
assert.equal(hash(profile),packet.profileHash);
function projection(before:any){
  assert.equal(hash(before),packet.beforeTemplateSha256);
  const receipt=(kind:'observer'|'dispatcher')=>{
    const code=before.Resources[`ScientificV2${kind[0].toUpperCase()+kind.slice(1)}Function`].Properties.Code;
    assert.equal(code.S3Bucket,bucket);
    const m=code.S3Key.match(new RegExp(`^scientific-v2/${kind==='dispatcher'?'launching-dispatcher':kind}/([a-f0-9]{64})\\.zip$`));
    assert(m&&code.S3ObjectVersion);
    return {bucket,key:code.S3Key,versionId:code.S3ObjectVersion,
      sha256Base64:Buffer.from(m[1],'hex').toString('base64')};
  };
  const controllerHex=packet.controllerZipSha256.slice(7);
  const receipts={controller:{bucket,key:`scientific-v2/controller/${controllerHex}.zip`,
    versionId:packet.controllerZipVersionId,
    sha256Base64:Buffer.from(controllerHex,'hex').toString('base64')},
    observer:receipt('observer'),dispatcher:receipt('dispatcher')};
  const p=planActiveRegisteredHostsAfterCompanionV2(before,packet.beforeTemplateSha256,
    'v2-adaptive-acceptance-20260917',profile,receipts);
  assert.equal(p.afterTemplateHash,packet.afterTemplateSha256);
  assert.deepEqual(p.addedVersionLogicalIds,packet.addedVersionLogicalIds);
  assert.deepEqual(p.template,load(historicalProposal,'projected-template.redacted.json'));
  assert.equal(packet.changeSetName,
    `research-fast-path-registered-hosts-${rollback?'recovery-':''}${p.afterTemplateHash.slice(7,23)}`);
  return p;
}
async function exactS3(targetBucket:string,key:string,version:string,expected:string,
  owner:'operator'|'file-publishing-role'){
  const credentials=owner==='file-publishing-role'?assume('file-publishing-role').credentials:(()=>{
    const c=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile',
      'adaptive-rho-deploy','--format','process'],{encoding:'utf8',timeout:30000,
        windowsHide:true,stdio:['ignore','pipe','pipe']}));
    assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
    return {accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken};
  })();
  const s3=new S3Client({region,maxAttempts:1,credentials,
    requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
  try{const got=await s3.send(new GetObjectCommand({Bucket:targetBucket,Key:key,VersionId:version,
    ExpectedBucketOwner:account}));
    assert.equal(got.VersionId,version);assert.equal(sha(Buffer.from(await got.Body!.transformToByteArray())),expected);
  }finally{s3.destroy();}
}
async function fresh(expected:string){
  const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);
  assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  if(rollback){
    const policyArn=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformCloudFormationExecutionDev`;
    const policy=op(['iam','get-policy','--policy-arn',policyArn]).Policy;
    assert.equal(policy.DefaultVersionId,'v18');
    const document=op(['iam','get-policy-version','--policy-arn',policyArn,
      '--version-id','v18']).PolicyVersion.Document;
    const exact={Sid:'ReadExactVersionedScientificControllerZip',Effect:'Allow',
      Action:'s3:GetObjectVersion',
      Resource:`arn:aws:s3:::${bucket}/scientific-v2/controller/${packet.controllerZipSha256.slice(7)}.zip`,
      Condition:{StringEquals:{'s3:VersionId':packet.controllerZipVersionId}}};
    assert.deepEqual(document.Statement.filter((s:any)=>s.Sid===exact.Sid),[exact]);
  }
  const deploy=assume('deploy-role');
  const execution=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
  const other=cli(['cloudformation','describe-stacks','--stack-name',control],deploy.env).Stacks[0];
  assert.equal(execution.StackStatus,rollback&&expected===packet.beforeTemplateSha256?
    'UPDATE_ROLLBACK_COMPLETE':'UPDATE_COMPLETE');
  assert.equal(other.StackStatus,'UPDATE_COMPLETE');
  assert.equal(execution.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const before=template(stack,deploy.env);assert.equal(hash(before),expected,'ExecutionPlane drift');
  assert.equal(hash(template(control,deploy.env)),packet.otherStackTemplateSha256,'ControlPlane drift');
  for(const status of ['RUNNING','PENDING'])assert.deepEqual(
    op(['ecs','list-tasks','--cluster',cluster,'--desired-status',status]).taskArns,[]);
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
  assert.equal(op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
    JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${packet.campaign}`},sk:{S:'STATE'}}),'--consistent-read']).Item,undefined);
  if(expected===packet.beforeTemplateSha256){
    const validator=load(join(prior,'active-validator'),'completion.json');
    const finalizer=load(join(prior,'active-finalizer-after-validator'),'completion.json');
    const companion=load(join(prior,'active-companion'),'completion.json');
    for(const [name,completed] of [['validator',validator],['finalizer',finalizer]] as const){
      const found=op(['lambda','get-function','--function-name',`adaptive-rho-dev-scientific-${name}`,
        '--qualifier',completed.version]).Configuration;
      assert.equal(found.FunctionArn,completed.qualifiedVersionArn);assert.equal(found.State,'Active');
      const id=`ScientificV2${name[0].toUpperCase()+name.slice(1)}Function`;
      assert.deepEqual(found.Environment.Variables,before.Resources[id].Properties.Environment.Variables);
    }
    const machine=op(['stepfunctions','describe-state-machine','--state-machine-arn',companion.qualifiedVersionArn]);
    assert.equal(machine.stateMachineArn,companion.qualifiedVersionArn);assert.equal(machine.status,'ACTIVE');
    assert.deepEqual(JSON.parse(machine.definition),before.Resources.ScientificV2FinalizerCompanion.Properties.Definition);
    const plan=profile.plan;
    await exactS3(`adaptive-rho-dev-artifacts-${account}-${region}`,
      plan.key,plan.version,plan.sha256,'operator');
    await exactS3(bucket,`scientific-v2/controller/${packet.controllerZipSha256.slice(7)}.zip`,
      packet.controllerZipVersionId,packet.controllerZipSha256,'file-publishing-role');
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
  if(mode==='verify'||mode==='recovery-verify'||mode==='rollback-verify'){
    assert(existsSync(join(out,'execute-intent.json')),'no execute intent');
    const d=assume('deploy-role');
    const s=cli(['cloudformation','describe-stacks','--stack-name',stack],d.env).Stacks[0];
    const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],d.env).StackEvents;
    assert(!String(s.StackStatus).includes('ROLLBACK'));
    assert(!events.some((e:any)=>e.ClientRequestToken===packet.changeSetName&&String(e.ResourceStatus).includes('FAILED')));
    if(s.StackStatus==='UPDATE_IN_PROGRESS'){console.log(JSON.stringify({stage:packet.phase,status:s.StackStatus}));return;}
    assert.equal(s.StackStatus,'UPDATE_COMPLETE');
  }
  const verifying=mode==='verify'||mode==='recovery-verify'||mode==='rollback-verify';
  const f=await fresh(verifying?packet.afterTemplateSha256:packet.beforeTemplateSha256);
  const baseline=verifying?load(out,'baseline.json'):f.before;
  const p=projection(baseline),name=packet.changeSetName,key=p.afterTemplateHash.slice(7)+'.json';
  if(mode==='dry-run'||mode==='recovery-dry-run'||mode==='rollback-dry-run'){
    console.log(JSON.stringify({stage:packet.phase,preflight:'PASS',
    before:packet.beforeTemplateSha256,after:p.afterTemplateHash,changeSet:name,awsWrites:0}));return;}
  if(mode==='publish'){
    assert(!existsSync(join(out,'publish-intent.json')),'prior publication intent; no retry');
    const body=Buffer.from(JSON.stringify(p.template));assert.equal(sha(body),p.afterTemplateHash);
    const pub=assume('file-publishing-role');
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
      assert.equal(got.VersionId,ack.VersionId);assert.equal(sha(Buffer.from(await got.Body!.transformToByteArray())),p.afterTemplateHash);
      save('publish-readback.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,hash:p.afterTemplateHash});
    }finally{s3.destroy();}
    console.log(JSON.stringify({stage:packet.phase,published:true,templateHash:p.afterTemplateHash}));return;
  }
  if(mode==='create'||mode==='rollback-create'){
    assert(!existsSync(join(out,'create-intent.json')),'prior create intent; no retry');
    const published=load(rollback?historicalStage:out,'publish-readback.json');
    assert.equal(published.hash,p.afterTemplateHash);
    assert.equal(published.key,key);assert(published.versionId);
    if(rollback)save('baseline.json',f.before);
    save('create-intent.json',{at:new Date().toISOString(),name,templateHash:p.afterTemplateHash,
      versionId:published.versionId,baselineHash:packet.beforeTemplateSha256});
    const s=f.execution;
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
  const created=load(out,'create-ack.json');assert.equal(created.name,name);
  assert.equal(created.templateHash,p.afterTemplateHash);
  if(['review','execute','recovery-review','recovery-execute',
    'rollback-review','rollback-execute'].includes(mode)){
    const v=views(p,f.deploy.env,name);
    assert.equal(v.standard.ChangeSetId,created.changeSetId);
    assert.equal(v.detailed.ChangeSetId,created.changeSetId);
    const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,'active-registered-hosts',
      v.standard,v.detailed,v.proposed);
    const review={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      beforeTemplateHash:packet.beforeTemplateSha256,afterTemplateHash:p.afterTemplateHash,
      standardViewHash:hash(v.standard),detailedViewHash:hash(v.detailed),reviewed};
    const reviewFile=recovery?'recovery-review.json':'review.json';
    if(mode==='review'||mode==='recovery-review'||mode==='rollback-review'){
      save(reviewFile,review);console.log(JSON.stringify({stage:packet.phase,reviewPassed:true,recovery}));return;}
    const previous=load(out,reviewFile);
    for(const field of ['name','changeSetId','beforeTemplateHash','afterTemplateHash','standardViewHash','detailedViewHash'])
      assert.equal(review[field as keyof typeof review],previous[field],`review changed: ${field}`);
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
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],f.deploy.env).StackResourceSummaries;
  const versions:Record<string,string>={};
  for(const [kind,unknownId] of Object.entries(packet.addedVersionLogicalIds)){
    const id=unknownId as string;
    const arn=resources.find((x:any)=>x.LogicalResourceId===id)?.PhysicalResourceId;
    assert.match(arn??'',new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*$`));
    const found=op(['lambda','get-function','--function-name',arn]);
    assert.equal(found.Configuration.FunctionArn,arn);assert.equal(found.Configuration.State,'Active');
    const projectedTemplate=p.template as any;
    const fn=projectedTemplate.Resources[`ScientificV2${kind[0].toUpperCase()+kind.slice(1)}Function`];
    assert.deepEqual(found.Configuration.Environment.Variables,fn.Properties.Environment.Variables);
    assert.equal(found.Configuration.CodeSha256,projectedTemplate.Resources[id].Properties.CodeSha256);
    versions[kind]=arn;
  }
  save('completion.json',{at:new Date().toISOString(),stage:packet.phase,templateHash:p.afterTemplateHash,
    changeSetId:created.changeSetId,qualifiedVersions:versions,stackStatus:'UPDATE_COMPLETE',
    companionCompletionReceiptSha256:packet.companionCompletionReceiptSha256});
  console.log(JSON.stringify({stage:packet.phase,verified:true,qualifiedVersions:versions,
    templateHash:p.afterTemplateHash}));
}
main().catch((error:any)=>{console.error(scrub({stage:'active-registered-hosts',mode,stopped:true,
  error:error?.stderr?.toString()??error?.message??String(error)}));process.exitCode=1;});
