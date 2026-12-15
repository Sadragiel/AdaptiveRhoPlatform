/** Approved step-4 six-stage continuation: first (validator) stage only.
 * Invoke one mode at a time. Each mutation has a durable intent and no retry.
 * This operator transport does not alter the approved projection/reviewer. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {planActiveValidatorRenewalV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {reviewActiveScientificRebindChangeSet} from '../lib/scientific-active-rebind-review-v2.js';

const mode=process.argv[2];
assert(['dry-run','publish','create','diagnose','diagnose-all','diagnose-review-replay','review','execute','verify',
  'recovery-review','recovery-execute','recovery-verify'].includes(mode),'unknown stage mode');
const recovery=mode.startsWith('recovery-');
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(source,'step4-six-stage-execution-20261010/active-validator');
mkdirSync(out,{recursive:true});
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const proposalFile=join(source,'step4-six-stage-rebind-continuation-proposal-20261010.json');
assert.equal(sha(readFileSync(proposalFile)),'sha256:536ffaa1f436d39819ec643c5cca62f0e4fa262f1efe4037e216a42b17d5a321');
const proposal=JSON.parse(readFileSync(proposalFile,'utf8'));
assert.equal(proposal.campaign,'v2-adaptive-e2e-20261009125600');
assert.deepEqual(proposal.remainingCapsIfApproved.conditionalS3PutObject,7);
const recoveryRoot=join(source,'step4-validator-review-only-recovery-transport-v3-20261010');
const recoveryPacketPath=join(recoveryRoot,'packet.json');
const recoveryPacket=recovery?JSON.parse(readFileSync(recoveryPacketPath,'utf8')):undefined;
if(recovery){
  assert.equal(recoveryPacket.antecedentSixStageProposalSha256,sha(readFileSync(proposalFile)));
  assert.equal(recoveryPacket.campaign,proposal.campaign);
  assert.equal(recoveryPacket.phase,'active-validator');
  assert.equal(recoveryPacket.ifSeparatelyApproved.maximumCloudFormationExecuteChangeSet,1);
  assert.equal(recoveryPacket.ifSeparatelyApproved.maximumS3PutObject,0);
  assert.equal(recoveryPacket.ifSeparatelyApproved.maximumCloudFormationCreateChangeSet,0);
  assert.equal(recoveryPacket.executionAuthorized,false);
  if(mode==='recovery-execute')
    assert.equal(sha(readFileSync(recoveryPacketPath)),process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_SHA256,
      'separate approval must identify the exact recovery packet hash');
}
const inventoryFile=recovery?join(recoveryRoot,'source-inventory.json'):
  join(source,'step4-rebind-closure-source-inventory-20261010.json');
assert.equal(sha(readFileSync(inventoryFile)),recovery?recoveryPacket.sourceInventorySha256:proposal.sourceInventorySha256);
const inventory=JSON.parse(readFileSync(inventoryFile,'utf8'));
for(const [path,digest] of Object.entries(inventory.files))
  if(!(mode==='diagnose-review-replay'&&[
    'infra/lib/scientific-upstream-release-review.ts',
    'infra/test/scientific-active-rebind-review-v2.test.ts',
  ].includes(path)))assert.equal(sha(readFileSync(join(root,path))),digest,`approved source drift: ${path}`);
if(recovery){
  const receipt=(name:string,digest:string)=>assert.equal(sha(readFileSync(join(out,name))),digest,`historical ${name} drift`);
  receipt('publish-readback.json',recoveryPacket.completedNoWriteAdoptions.templatePublicationReceiptSha256);
  receipt('create-ack.json',recoveryPacket.completedNoWriteAdoptions.createChangeSetAckSha256);
  receipt('diagnostic-all-effects.json',recoveryPacket.diagnostic.allEffectsEvidenceSha256);
  receipt('review-replay.json',recoveryPacket.diagnostic.reviewReplayEvidenceSha256);
  receipt('review-replay-standard.json',recoveryPacket.diagnostic.standardViewReceiptSha256);
  receipt('review-replay-detailed.json',recoveryPacket.diagnostic.detailedViewReceiptSha256);
  assert.equal(recoveryPacket.baselineTemplateSha256,'sha256:2914b44e30f72de7c3e5ccb020a4364c6371bd000756c60b90c5ff272467eef1');
  assert.equal(recoveryPacket.proposedTemplateSha256,'sha256:43e56828c3b6e3f10a946d5f914e2252abf8bc298adc1a3c409fe617449c4011');
  assert.equal(recoveryPacket.changeSetName,'research-fast-path-validator-43e56828c3b6e3f1');
}

const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/,'exact approved account must be supplied at invocation');
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const control='AdaptiveRhoPlatform-dev-ControlPlane',cluster='adaptive-rho-dev-execution';
const image='sha256:7cbab365a8e6f5d1eed07b82fbada4ad79fe21e4be3284916f3b317defd04265';
const scope='sha256:5a8a3a01529718126b7dc3e13d7a9f046a24b304f7c0077baa4f41a64706e764';
const initial='sha256:2914b44e30f72de7c3e5ccb020a4364c6371bd000756c60b90c5ff272467eef1';
const bucket=`cdk-hnb659fds-assets-${account}-${region}`;
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(name:string,value:unknown){const path=join(out,name);const fd=openSync(path,'wx',0o600);
  try{writeSync(fd,scrub(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}}
function load(name:string){return JSON.parse(readFileSync(join(out,name),'utf8').replaceAll('<ACCOUNT_ID>',account));}
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return raw.trim()?JSON.parse(raw):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
function assumed(kind:'deploy-role'|'file-publishing-role'){
  const role=`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`;
  const c=op(['sts','assume-role','--role-arn',role,'--role-session-name','step4-validator','--duration-seconds','900']).Credentials;
  assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
  return {env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},
    credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};
}
function template(name:string,env:NodeJS.ProcessEnv,changeSet?:string){
  const body=cli(['cloudformation','get-template','--stack-name',name,'--template-stage','Original',
    ...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;
  return typeof body==='string'?JSON.parse(body):body;
}
function fresh(expectedExecutionHash=initial){
  const caller=op(['sts','get-caller-identity']);
  assert.equal(caller.Account,account);
  assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const deploy=assumed('deploy-role');
  const executionStack=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
  const controlStack=cli(['cloudformation','describe-stacks','--stack-name',control],deploy.env).Stacks[0];
  assert.equal(executionStack.StackStatus,'UPDATE_COMPLETE');assert.equal(controlStack.StackStatus,'UPDATE_COMPLETE');
  assert.equal(executionStack.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-${region}`);
  const before=template(stack,deploy.env),other=template(control,deploy.env);
  assert.equal(hash(before),expectedExecutionHash,'ExecutionPlane baseline drift');
  assert.equal(hash(other),'sha256:58957423030770655c9175bb9e134e980a5fa3d5e6395e7a551b15fe1f210445','ControlPlane baseline drift');
  for(const state of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster',cluster,'--desired-status',state]).taskArns,[]);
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
  const found=op(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids',`imageDigest=${image}`]);
  assert.equal(found.imageDetails?.[0]?.imageDigest,image);
  const previous=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
    JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${proposal.campaign}`},sk:{S:'STATE'}}),'--consistent-read']);
  assert.equal(previous.Item,undefined,'technical campaign already registered');
  return {before,executionStack,controlStack,deploy,at:new Date().toISOString()};
}
function projection(before:any){
  const p=planActiveValidatorRenewalV2(before,initial,'v2-adaptive-acceptance-20260917',proposal.campaign,scope,image);
  assert.equal(hash(p.template),p.afterTemplateHash);
  return p;
}
const stageName=(digest:string)=>`research-fast-path-validator-${digest.slice(7,23)}`;
function changeSetViews(p:any,env:NodeJS.ProcessEnv,name:string){
  const standard=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--no-include-property-values'],env);
  if(standard.Status!=='CREATE_COMPLETE')return {status:standard.Status,reason:standard.StatusReason};
  const detailed=cli(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],env);
  const proposed=template(stack,env,name);
  assert.equal(hash(proposed),p.afterTemplateHash,'change set template drift');
  return {standard,detailed,proposed};
}
async function main(){
  if(mode==='recovery-verify'){
    assert(existsSync(join(out,'execute-intent.json')),'no execution intent to reconcile');
    const deploy=assumed('deploy-role');
    const state=cli(['cloudformation','describe-stacks','--stack-name',stack],deploy.env).Stacks[0];
    const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],deploy.env).StackEvents;
    assert(!String(state.StackStatus).includes('ROLLBACK'),'rollback detected');
    assert(!events.some((e:any)=>e.ClientRequestToken===recoveryPacket.changeSetName&&
      String(e.ResourceStatus).includes('FAILED')),'stage failure');
    if(state.StackStatus==='UPDATE_IN_PROGRESS'){
      console.log(JSON.stringify({stage:'active-validator',status:'UPDATE_IN_PROGRESS',awsWrites:0}));return;
    }
    assert.equal(state.StackStatus,'UPDATE_COMPLETE','unexpected stack status');
  }
  const historical=(mode==='verify'||mode==='recovery-verify')?load('baseline.json'):undefined;
  if(historical)assert.equal(hash(historical),initial,'recorded baseline changed');
  const expected=(mode==='verify'||mode==='recovery-verify')?load('publish-readback.json').hash:initial;
  const f=fresh(expected),p=projection(historical??f.before),name=stageName(p.afterTemplateHash),key=p.afterTemplateHash.slice(7)+'.json';
  if(recovery){
    const published=load('publish-readback.json'),created=load('create-ack.json');
    assert.equal(published.hash,p.afterTemplateHash);assert.equal(published.key,key);
    assert.equal(published.versionId,recoveryPacket.completedNoWriteAdoptions.templateS3VersionId);
    assert.equal(created.name,name);assert.equal(created.templateHash,p.afterTemplateHash);
    assert.equal(recoveryPacket.proposedTemplateSha256,p.afterTemplateHash);
    if(mode==='recovery-review'||mode==='recovery-execute'){
      const views=changeSetViews(p,f.deploy.env,name);
      assert('standard' in views&&'detailed' in views&&'proposed' in views,'change set not reviewable');
      assert.equal(views.standard.ChangeSetId,created.changeSetId);
      assert.equal(views.detailed.ChangeSetId,created.changeSetId);
      const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,'active-validator',views.standard,views.detailed,views.proposed);
      const review={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
        baselineHash:hash(f.before),templateHash:hash(views.proposed),
        standardViewHash:hash(views.standard),detailedViewHash:hash(views.detailed),reviewed};
      if(mode==='recovery-review'){
        save('recovery-review.json',review);
        console.log(JSON.stringify({stage:'active-validator',recoveryReview:'PASS',awsWrites:0}));return;
      }
      const previous=load('recovery-review.json');
      for(const field of ['name','changeSetId','baselineHash','templateHash','standardViewHash','detailedViewHash'])
        assert.equal(review[field as keyof typeof review],previous[field],`recovery review changed: ${field}`);
      assert(!existsSync(join(out,'execute-intent.json')),'prior execute intent; no automatic retry');
      save('execute-intent.json',{at:new Date().toISOString(),name,changeSetId:created.changeSetId,
        baselineHash:initial,templateHash:p.afterTemplateHash,approvedPacketSha256:sha(readFileSync(recoveryPacketPath))});
      cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,
        '--client-request-token',name],f.deploy.env);
      save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});
      console.log(JSON.stringify({stage:'active-validator',executionAccepted:true}));return;
    }
  }
  if(mode==='dry-run'){
    console.log(JSON.stringify({stage:'active-validator',preflight:'PASS',baselineHash:initial,
      proposedTemplateHash:p.afterTemplateHash,changeSet:name,awsWrites:0}));return;
  }
  if(mode==='publish'){
    assert(!existsSync(join(out,'publish-intent.json')),'prior template intent; read-only reconcile required');
    const body=Buffer.from(JSON.stringify(p.template));assert.equal(sha(body),p.afterTemplateHash);
    const pub=assumed('file-publishing-role');
    const s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,
      requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
    try{
      save('baseline.json',f.before);
      save('publish-intent.json',{at:new Date().toISOString(),stage:'active-validator',key,hash:p.afterTemplateHash,bytes:body.length});
      const ack=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',
        ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(p.afterTemplateHash.slice(7),'hex').toString('base64')}));
      assert(ack.VersionId&&ack.VersionId!=='null');
      save('publish-ack.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,hash:p.afterTemplateHash});
      const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:ack.VersionId,ExpectedBucketOwner:account}));
      assert.equal(got.VersionId,ack.VersionId);assert.equal(got.ContentLength,body.length);
      assert.equal(sha(Buffer.from(await got.Body!.transformToByteArray())),p.afterTemplateHash);
      save('publish-readback.json',{at:new Date().toISOString(),key,versionId:ack.VersionId,hash:p.afterTemplateHash,bytes:body.length});
    }finally{s3.destroy();}
    console.log(JSON.stringify({stage:'active-validator',published:true,templateHash:p.afterTemplateHash}));return;
  }
  if(mode==='create'){
    assert(!existsSync(join(out,'create-intent.json')),'prior create intent; read-only reconcile required');
    const receipt=load('publish-readback.json');assert.equal(receipt.hash,p.afterTemplateHash);assert.equal(receipt.key,key);
    const s=f.executionStack;
    save('create-intent.json',{at:new Date().toISOString(),name,templateHash:p.afterTemplateHash,
      versionId:receipt.versionId,baselineHash:initial});
    const ack=cli(['cloudformation','create-change-set','--stack-name',stack,'--change-set-name',name,
      '--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(receipt.versionId)}`,
      '--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,
      ...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),
      ...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),
      ...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],f.deploy.env);
    save('create-ack.json',{at:new Date().toISOString(),name,changeSetId:ack.Id,stackId:ack.StackId,
      templateHash:p.afterTemplateHash});
    console.log(JSON.stringify({stage:'active-validator',created:true,changeSet:name}));return;
  }
  const created=load('create-ack.json');assert.equal(created.name,name);
  if(mode==='diagnose'||mode==='diagnose-all'||mode==='diagnose-review-replay'||mode==='review'||mode==='execute'){
    const views=changeSetViews(p,f.deploy.env,name);
    if(!('standard' in views)){console.log(JSON.stringify(views));return;}
    assert.equal(views.standard.ChangeSetId,created.changeSetId);
    if(mode==='diagnose'){
      const id='AdaptiveControllerWorkflow';
      const summary={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
        baselineHash:hash(f.before),proposedTemplateHash:hash(views.proposed),
        baselineResource:f.before.Resources[id],proposedResource:views.proposed.Resources[id],
        semanticEqual:JSON.stringify(f.before.Resources[id])===JSON.stringify(views.proposed.Resources[id]),
        standard:views.standard.Changes.filter((c:any)=>c.ResourceChange?.LogicalResourceId===id),
        detailed:views.detailed.Changes.filter((c:any)=>c.ResourceChange?.LogicalResourceId===id),
        standardIds:views.standard.Changes.map((c:any)=>c.ResourceChange?.LogicalResourceId),
        detailedIds:views.detailed.Changes.map((c:any)=>c.ResourceChange?.LogicalResourceId)};
      save('diagnostic.json',summary);
      console.log(JSON.stringify({diagnosed:true,semanticEqual:summary.semanticEqual,
        standardIds:summary.standardIds,detailedIds:summary.detailedIds}));return;
    }
    if(mode==='diagnose-all'){
      const expectedCore=[p.addedVersionLogicalId,'ScientificV2ValidatorFunction'];
      const passive=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'];
      const ids=(view:any)=>view.Changes.map((c:any)=>c.ResourceChange?.LogicalResourceId).sort();
      const same=Object.fromEntries(passive.map(id=>[id,
        JSON.stringify(f.before.Resources[id])===JSON.stringify(views.proposed.Resources[id])]));
      const evidence={at:new Date().toISOString(),name,changeSetId:created.changeSetId,
        baselineHash:hash(f.before),proposedTemplateHash:hash(views.proposed),
        expectedCore:expectedCore.sort(),passive,
        unchangedTemplateResources:same,standardIds:ids(views.standard),detailedIds:ids(views.detailed),
        standardPassive:views.standard.Changes.filter((c:any)=>passive.includes(c.ResourceChange?.LogicalResourceId)),
        detailedPassive:views.detailed.Changes.filter((c:any)=>passive.includes(c.ResourceChange?.LogicalResourceId))};
      save('diagnostic-all-effects.json',evidence);
      console.log(JSON.stringify({diagnosedAll:true,unchangedTemplateResources:same,
        standardIds:evidence.standardIds,detailedIds:evidence.detailedIds}));return;
    }
    const reviewed=reviewActiveScientificRebindChangeSet(f.before,p,'active-validator',views.standard,views.detailed,views.proposed);
    if(mode==='diagnose-review-replay'){
      save('review-replay-standard.json',views.standard);
      save('review-replay-detailed.json',views.detailed);
      save('review-replay.json',{at:new Date().toISOString(),name,
        standardViewHash:hash(views.standard),detailedViewHash:hash(views.detailed),
        baselineHash:hash(f.before),templateHash:hash(views.proposed),reviewed,awsWrites:0});
      console.log(JSON.stringify({reviewReplay:'PASS',name,awsWrites:0}));return;
    }
    if(mode==='review'){
      save('review.json',{at:new Date().toISOString(),name,baselineHash:initial,templateHash:p.afterTemplateHash,
        changeSetId:created.changeSetId,reviewedEffectsHash:hash(views.standard.Changes),reviewed});
      console.log(JSON.stringify({stage:'active-validator',reviewPassed:true,changeSet:name}));return;
    }
    const review=load('review.json');assert.equal(review.changeSetId,created.changeSetId);
    assert.equal(review.templateHash,p.afterTemplateHash);assert.equal(review.reviewedEffectsHash,hash(views.standard.Changes));
    assert(!existsSync(join(out,'execute-intent.json')),'prior execute intent; read-only reconcile required');
    save('execute-intent.json',{at:new Date().toISOString(),name,changeSetId:created.changeSetId,
      baselineHash:initial,templateHash:p.afterTemplateHash});
    cli(['cloudformation','execute-change-set','--stack-name',stack,'--change-set-name',name,
      '--client-request-token',name],f.deploy.env);
    save('execute-ack.json',{at:new Date().toISOString(),name,accepted:true});
    console.log(JSON.stringify({stage:'active-validator',executionAccepted:true}));return;
  }
  assert(mode==='verify'||mode==='recovery-verify');
  assert(existsSync(join(out,'execute-intent.json')));
  const state=cli(['cloudformation','describe-stacks','--stack-name',stack],f.deploy.env).Stacks[0];
  const events=cli(['cloudformation','describe-stack-events','--stack-name',stack],f.deploy.env).StackEvents;
  assert(!String(state.StackStatus).includes('ROLLBACK'),'rollback detected');
  assert(!events.some((e:any)=>e.ClientRequestToken===name&&String(e.ResourceStatus).includes('FAILED')),'stage failure');
  if(state.StackStatus!=='UPDATE_COMPLETE'){console.log(JSON.stringify({stage:'active-validator',status:state.StackStatus}));return;}
  const live=template(stack,f.deploy.env);assert.equal(hash(live),p.afterTemplateHash);
  const resources=cli(['cloudformation','list-stack-resources','--stack-name',stack],f.deploy.env).StackResourceSummaries;
  const arn=resources.find((x:any)=>x.LogicalResourceId===p.addedVersionLogicalId)?.PhysicalResourceId;
  assert.match(arn??'',new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-validator:[1-9][0-9]*$`));
  const version=arn.split(':').at(-1)!;
  const functionRead=op(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-validator','--qualifier',version]);
  assert.equal(functionRead.Configuration.FunctionArn,arn);assert.equal(functionRead.Configuration.Version,version);
  assert.equal(functionRead.Configuration.State,'Active');assert.equal(functionRead.Code.ResolvedImageUri,
    `${account}.dkr.ecr.${region}.amazonaws.com/adaptive-rho-dev-workers@${image}`);
  assert.deepEqual(functionRead.Configuration.Environment.Variables,
    (p.template as any).Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables);
  save('completion.json',{at:new Date().toISOString(),stage:'active-validator',templateHash:p.afterTemplateHash,
    changeSetId:created.changeSetId,qualifiedVersionArn:arn,version,imageDigest:image,scopeHash:scope,
    stackStatus:state.StackStatus});
  console.log(JSON.stringify({stage:'active-validator',verified:true,version,templateHash:p.afterTemplateHash}));
}
main().catch((error:any)=>{console.error(scrub({stage:'active-validator',mode,stopped:true,
  error:error?.stderr?.toString()??error?.message??String(error)}));process.exitCode=1;});
