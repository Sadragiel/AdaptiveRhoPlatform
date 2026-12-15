/** Durable one-action transport for the approved Step 5 six-document runtime-IAM amendment. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {upstreamIamDependentEffects,reviewUpstreamIamRelease} from '../lib/scientific-upstream-iam-release-review.js';
import {assertResearchFastPathRuntimeIam} from '../lib/research-fast-path-runtime-iam.js';

const [action,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(['publish','create','review','execute','verify'].includes(action));
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1',profile='adaptive-rho-deploy';assert.match(account,/^[0-9]{12}$/);
const recoveryV5=process.env.RESEARCH_FAST_PATH_RECOVERY_V5==='1';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),proposalDir=join(base,recoveryV5?'step5-upstream-binding-runtime-iam-proposal-20261011':'step5-runtime-iam-amendment-proposal-20261011'),out=join(base,recoveryV5?'step5-upstream-binding-runtime-iam-execution-20261011':'step5-runtime-iam-amendment-execution-20261011');mkdirSync(out,{recursive:true});
const manifestPath=join(proposalDir,'manifest.json'),packetPath=join(proposalDir,'packet.json'),projectionPath=join(proposalDir,'projection.redacted.json'),
 diagnosticPath=join(out,'diagnostic.json'),manifestHash=recoveryV5?'': 'sha256:33fac39d0e4a507112454c8252b6310997d383e9c7fd8d31ff46fd192af6fc8f',packetHash=recoveryV5?'':'sha256:62c211862090552d31c0ec6e11a9aef3b3ed28555df945781f2f7577b98d1b09',inventoryHash=recoveryV5?'':'sha256:54670dedec7b66f453738ead6dcf11a50bb83363aa73aa9a63fcac4c125fca6b',diagnosticHash='sha256:8d9c8204dfd298b4b9bc2bafb92b24fff76cf5c873be9d433bb2824376c4ce85';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const parse=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account)),manifest=parse(manifestPath),packet=parse(packetPath),proposed=parse(projectionPath);
const actualManifestHash=sha(readFileSync(manifestPath)),actualPacketHash=sha(readFileSync(packetPath));
if(!recoveryV5){assert.equal(actualManifestHash,manifestHash);assert.equal(actualPacketHash,packetHash);assert.equal(packet.sourceInventoryHash,inventoryHash);}
assert.equal(manifest.packetHash,actualPacketHash);assert.equal(packet.proposedTemplateHash,hash(proposed));
function save(name:string,value:unknown){const path=join(out,name);assert(!existsSync(path),`durable record exists: ${name}`);const f=openSync(path,'wx',0o600);try{writeSync(f,redact(value));fsyncSync(f);}finally{closeSync(f);}}
const cli=(args:string[],env:NodeJS.ProcessEnv=process.env)=>{const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const op=(args:string[])=>cli([...args,'--profile',profile]);
function assumed(kind:'deploy-role'|'file-publishing-role'){
 const c=op(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-${kind}-${account}-${region}`,'--role-session-name','step5-runtime-iam','--duration-seconds','900']).Credentials;
 assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);return{env:{...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}};
}
function template(env:NodeJS.ProcessEnv,changeSet?:string){const b=cli(['cloudformation','get-template','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])],env).TemplateBody;return typeof b==='string'?JSON.parse(b):b;}
function decode(value:any){if(value&&typeof value==='object')return value;assert.equal(typeof value,'string');try{return JSON.parse(value);}catch{return JSON.parse(decodeURIComponent(value));}}
function fresh(allowUpdate=false){
 const caller=op(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);const deploy=assumed('deploy-role');
 const execution=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane'],deploy.env).Stacks[0],control=cli(['cloudformation','describe-stacks','--stack-name','AdaptiveRhoPlatform-dev-ControlPlane'],deploy.env).Stacks[0];
 assert(allowUpdate?['UPDATE_IN_PROGRESS','UPDATE_COMPLETE'].includes(execution.StackStatus):execution.StackStatus==='UPDATE_COMPLETE');assert.equal(control.StackStatus,'UPDATE_COMPLETE');
 for(const desired of ['RUNNING','PENDING'])assert.deepEqual(op(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
 for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion','scientific-launch','scientific-observer','scientific-v2','experiment','control-smoke'])assert.deepEqual(op(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 for(const pk of [`SCIENTIFIC_CAMPAIGN#${packet.campaign}`,`ADMISSION#${packet.campaign}`,`SCIENTIFIC_VALIDATOR_GRANT#${packet.campaign}`,`SCIENTIFIC_OBSERVER_GRANT#${packet.campaign}`,`SCIENTIFIC_LAUNCH_GRANT#${packet.campaign}`,`SCIENTIFIC_UPSTREAM_RUNTIME#${packet.campaign}`]){const sk=pk.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE',row=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']);assert.equal(row.Item,undefined,`target identity exists: ${pk}`);}
 const budgets=op(['budgets','describe-budgets','--account-id',account]).Budgets;for(const [name,limit]of[['AdaptiveRhoPlatform-Monthly-20USD',20],['adaptive-rho-dev-monthly-5usd',8]]as const){const b=budgets.find((x:any)=>x.BudgetName===name);assert(b&&Number(b.BudgetLimit.Amount)===limit&&Number(b.CalculatedSpend.ActualSpend.Amount)<limit);}
 return{deploy,execution,before:template(deploy.env)};
}
const projection=(before:any)=>{assert.equal(hash(before),packet.baselineTemplateHash);const p={template:proposed,added:[],modified:packet.modified,removed:[]};assert.deepEqual(Object.keys(proposed).sort(),Object.keys(before).sort());return p;};
const bucket=`cdk-hnb659fds-assets-${account}-${region}`,key=packet.proposedTemplateHash.slice(7)+'.json',name=`research-fast-path-step5-runtime-iam-${packet.proposedTemplateHash.slice(7,23)}`;

async function main(){
 const f=fresh(action==='verify'),baseline=action==='verify'?parse(join(out,'baseline.redacted.json')):f.before,p=projection(baseline),body=Buffer.from(JSON.stringify(proposed));assert.equal(sha(body),packet.proposedTemplateHash);
 if(action==='publish'){
  assert(!existsSync(join(out,'publish-intent.json')));save('baseline.redacted.json',f.before);save('publish-intent.json',{name,key,templateHash:packet.proposedTemplateHash,bytes:body.length,at:new Date().toISOString()});
  const pub=assumed('file-publishing-role'),s3=new S3Client({region,maxAttempts:1,credentials:pub.credentials,requestHandler:{connectionTimeout:3000,requestTimeout:15000}});try{const put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(packet.proposedTemplateHash.slice(7),'hex').toString('base64')}));assert(put.VersionId&&put.VersionId!=='null');save('publish-ack.json',{key,versionId:put.VersionId,templateHash:packet.proposedTemplateHash,requestId:put.$metadata.requestId??'UNKNOWN',at:new Date().toISOString()});const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));assert(got.Body);const bytes=Buffer.from(await got.Body.transformToByteArray());assert.deepEqual(bytes,body);assert.equal(sha(bytes),packet.proposedTemplateHash);save('publish-readback.json',{key,versionId:put.VersionId,templateHash:packet.proposedTemplateHash,bytes:bytes.length,at:new Date().toISOString()});}finally{s3.destroy();}
  console.log(JSON.stringify({status:'PASS_RUNTIME_IAM_TEMPLATE_PUBLICATION',awsWrites:1,templateHash:packet.proposedTemplateHash}));return;
 }
 const publication=parse(join(out,'publish-readback.json'));assert.equal(publication.templateHash,packet.proposedTemplateHash);
 if(action==='create'){
  assert(!existsSync(join(out,'create-intent.json')));save('create-intent.json',{name,templateHash:packet.proposedTemplateHash,versionId:publication.versionId,at:new Date().toISOString()});
  const s=f.execution,ack=cli(['cloudformation','create-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',name,'--change-set-type','UPDATE','--template-url',`https://${bucket}.s3.${region}.amazonaws.com/${key}?versionId=${encodeURIComponent(publication.versionId)}`,'--role-arn',s.RoleARN,'--capabilities','CAPABILITY_NAMED_IAM','--client-token',name,...(s.Parameters?.length?['--parameters',...s.Parameters.map((x:any)=>`ParameterKey=${x.ParameterKey},UsePreviousValue=true`)]:[]),...(s.Tags?.length?['--tags',JSON.stringify(s.Tags)]:[]),...(s.NotificationARNs?.length?['--notification-arns',...s.NotificationARNs]:[])],f.deploy.env);save('create-ack.json',{name,changeSetId:ack.Id,stackId:ack.StackId,at:new Date().toISOString()});console.log(JSON.stringify({status:'PASS_RUNTIME_IAM_CHANGE_SET_CREATED',awsWrites:1}));return;
 }
 const created=parse(join(out,'create-ack.json'));assert.equal(created.name,name);
 const effectiveDiagnosticHash=recoveryV5?undefined:diagnosticHash;
 if(!recoveryV5){assert.equal(sha(readFileSync(diagnosticPath)),diagnosticHash,'diagnostic evidence changed');const diagnostic=parse(diagnosticPath);assert.equal(diagnostic.changeSetId,created.changeSetId);assert.equal(diagnostic.controllerSemanticEquality,true);assert.equal(diagnostic.controllerContextEqualityOutsideDefinition,true);}
 if(action==='verify'){
  const prior=parse(join(out,'review.json')),executeAck=parse(join(out,'execute-ack.json'));
  assert.equal(prior.name,name);assert.equal(prior.changeSetId,created.changeSetId);
  assert.equal(prior.proposedTemplateHash,packet.proposedTemplateHash);assert.equal(prior.diagnosticHash,effectiveDiagnosticHash);
  assert.equal(executeAck.name,name);assert.equal(executeAck.accepted,true);assert(existsSync(join(out,'execute-intent.json')));
  cli(['cloudformation','wait','stack-update-complete','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane'],f.deploy.env);
  const live=template(f.deploy.env);assert.equal(hash(live),packet.proposedTemplateHash);
  const inventory=cli(['cloudformation','list-stack-resources','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane'],f.deploy.env).StackResourceSummaries,readback:any={};
  for(const id of packet.modified){const resource=live.Resources[id],physical=inventory.find((x:any)=>x.LogicalResourceId===id)?.PhysicalResourceId;assert(physical,`missing physical resource: ${id}`);if(resource.Type==='AWS::IAM::Role'){const names:Record<string,string>={ScientificV2DispatcherRole:'ScopedScientificObservation',ScientificV2ObserverRole:'ScopedScientificObservation',ScientificV2ObserverWorkflowRole:'InvokePinnedObserver',ScientificV2LaunchWorkflowRole:'BoundedScientificLaunch'},got=op(['iam','get-role-policy','--role-name',physical,'--policy-name',names[id]]);assert.deepEqual(decode(got.PolicyDocument),resource.Properties.Policies.find((x:any)=>x.PolicyName===names[id]).PolicyDocument);readback[id]={physicalId:physical,policyName:names[id],documentHash:hash(decode(got.PolicyDocument))};}else{const meta=op(['iam','get-policy','--policy-arn',physical]).Policy,got=op(['iam','get-policy-version','--policy-arn',physical,'--version-id',meta.DefaultVersionId]).PolicyVersion;assert(got.IsDefaultVersion);assert.deepEqual(decode(got.Document),resource.Properties.PolicyDocument);readback[id]={physicalId:physical,defaultVersionId:meta.DefaultVersionId,documentHash:hash(decode(got.Document))};}}
  assertResearchFastPathRuntimeIam(live,{dispatcher:policy(live,'ScientificV2DispatcherRole','ScopedScientificObservation'),observer:policy(live,'ScientificV2ObserverRole','ScopedScientificObservation'),observerWorkflow:policy(live,'ScientificV2ObserverWorkflowRole','InvokePinnedObserver'),launchWorkflow:policy(live,'ScientificV2LaunchWorkflowRole','BoundedScientificLaunch'),controllerParts:[policy(live,'ScientificV2ControllerPolicyA'),policy(live,'ScientificV2ControllerPolicyB')]});
  const completion={approvalId:manifest.approvalId,manifestHash:actualManifestHash,packetHash:actualPacketHash,templateHash:hash(live),changeSetId:created.changeSetId,diagnosticHash:effectiveDiagnosticHash,reviewedEffectsHash:hash(prior),readback,awsWrites:3,status:'COMPLETE',at:new Date().toISOString()};save('completion.json',completion);console.log(JSON.stringify({status:'PASS_RUNTIME_IAM_AMENDMENT_COMPLETE',templateHash:completion.templateHash,completionHash:hash(completion),awsWrites:3}));return;
 }
 cli(['cloudformation','wait','change-set-create-complete','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',name],f.deploy.env);
 const standard=cli(['cloudformation','describe-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',name,'--no-include-property-values'],f.deploy.env),detailed=cli(['cloudformation','describe-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',name,'--include-property-values'],f.deploy.env),changeTemplate=template(f.deploy.env,name),effects=upstreamIamDependentEffects(baseline,packet.modified),review=reviewUpstreamIamRelease(baseline,p,effects,standard,detailed,changeTemplate,{additionalPassiveWorkflowIds:['AdaptiveControllerWorkflow']}),reviewRecord={name,changeSetId:created.changeSetId,baselineTemplateHash:hash(baseline),proposedTemplateHash:hash(changeTemplate),standardHash:hash(standard),detailedHash:hash(detailed),diagnosticHash:effectiveDiagnosticHash,review,effects,at:new Date().toISOString()};
 if(action==='review'){save('review.json',reviewRecord);console.log(JSON.stringify({status:'PASS_RUNTIME_IAM_STRICT_REVIEW',awsWrites:0,reviewedEffectsHash:hash(reviewRecord)}));return;}
 const prior=parse(join(out,'review.json'));
 const immutableReviewKeys=(['name','changeSetId','baselineTemplateHash','proposedTemplateHash','standardHash','detailedHash'] as const);
 for(const k of immutableReviewKeys)assert.equal(reviewRecord[k],prior[k],`review drift: ${k}`);
 if(action==='execute'){assert(!existsSync(join(out,'execute-intent.json')));save('execute-intent.json',{name,changeSetId:created.changeSetId,templateHash:packet.proposedTemplateHash,at:new Date().toISOString()});cli(['cloudformation','execute-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',name,'--client-request-token',name],f.deploy.env);save('execute-ack.json',{name,accepted:true,at:new Date().toISOString()});console.log(JSON.stringify({status:'ACCEPTED_RUNTIME_IAM_EXECUTION',awsWrites:1}));return;}
 assert.fail('unsupported action');
}
function policy(t:any,id:string,name?:string){return name?t.Resources[id].Properties.Policies.find((x:any)=>x.PolicyName===name).PolicyDocument:t.Resources[id].Properties.PolicyDocument;}
main().catch((e:any)=>{console.error(redact({status:'STOPPED',action,error:e?.stderr?.toString()??e?.message??String(e)}));process.exitCode=1;});
