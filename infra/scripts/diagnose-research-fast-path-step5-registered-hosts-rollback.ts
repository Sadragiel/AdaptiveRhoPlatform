/** Read-only diagnosis for the Step 5 registered-hosts rollback. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy';
const stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const changeSet='research-fast-path-step5-registered-hosts-c54c86bff796a84f';
const role=`cdk-hnb659fds-cfn-exec-role-${account}-${region}`;
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(base,'step5-log-options-registered-hosts-rollback-diagnostic-20261012');
const stage=join(base,'step5-log-options-six-stage-execution-20261012/registered-hosts');
const zipCompletion=JSON.parse(readFileSync(join(base,
  'step5-log-options-zip-publication-20261012/completion.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const redact=(value:unknown)=>JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,
  '--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,
  maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();
 return raw?JSON.parse(raw):{};};
const template=(change?:string)=>{const body=cli(['cloudformation','get-template','--stack-name',stack,
  '--template-stage','Original',...(change?['--change-set-name',change]:[])]).TemplateBody;
 return typeof body==='string'?JSON.parse(body):body;};
const actions=(statement:any)=>Array.isArray(statement.Action)?statement.Action:[statement.Action];
const resources=(statement:any)=>Array.isArray(statement.Resource)?statement.Resource:[statement.Resource];
const values=(value:any)=>Array.isArray(value)?value:[value];
const match=(pattern:string,value:string)=>new RegExp('^'+pattern.replace(/[.+^${}()|[\]\\]/g,'\\$&')
  .replaceAll('*','.*').replaceAll('?','.')+'$').test(value);
function allows(document:any,resource:string,versionId:string){return document.Statement.some((s:any)=>
  s.Effect==='Allow'&&actions(s).some((a:any)=>match(String(a),'s3:GetObjectVersion'))&&
  resources(s).some((r:any)=>match(String(r),resource))&&(()=>{const condition=s.Condition?.StringEquals?.['s3:VersionId'];
    return condition===undefined||values(condition).includes(versionId);})());}

const caller=cli(['sts','get-caller-identity']);
assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const stackRead=cli(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0];
assert.equal(stackRead.StackStatus,'UPDATE_ROLLBACK_COMPLETE');
assert.equal(stackRead.RoleARN,`arn:aws:iam::${account}:role/${role}`);
const events=cli(['cloudformation','describe-stack-events','--stack-name',stack]).StackEvents;
const failed=events.filter((event:any)=>event.ClientRequestToken===changeSet&&
  String(event.ResourceStatus).includes('FAILED'));
assert(failed.length>=2,'expected registered-hosts rollback failures were not found');
const summaries=cli(['cloudformation','list-stack-resources','--stack-name',stack]).StackResourceSummaries;
const liveTemplate=template();
// Executed change sets are normally removed by CloudFormation. The first diagnostic
// call proved this one is now absent, so do not retry it; bind to its durable review.
assert.equal(process.env.RESEARCH_FAST_PATH_CHANGE_SET_ABSENT,'1');
const durableReview=JSON.parse(readFileSync(join(stage,'review.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const proposedTemplate=JSON.parse(readFileSync(join(stage,'projection.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const attached=cli(['iam','list-attached-role-policies','--role-name',role]).AttachedPolicies;
const attachedDocuments:any[]=[];
for(const attachedPolicy of attached){const policy=cli(['iam','get-policy','--policy-arn',attachedPolicy.PolicyArn]).Policy;
 const version=cli(['iam','get-policy-version','--policy-arn',attachedPolicy.PolicyArn,
   '--version-id',policy.DefaultVersionId]).PolicyVersion;
 attachedDocuments.push({policyName:attachedPolicy.PolicyName,policyArn:attachedPolicy.PolicyArn,
   defaultVersionId:policy.DefaultVersionId,document:version.Document});}
const inlineNames=cli(['iam','list-role-policies','--role-name',role]).PolicyNames;
const inlineDocuments=inlineNames.map((policyName:string)=>{const row=cli(['iam','get-role-policy',
  '--role-name',role,'--policy-name',policyName]);return{policyName,document:row.PolicyDocument};});
const required=Object.fromEntries(['controller','observer','dispatcher'].map(kind=>{const receipt=zipCompletion.receipts[kind];
 const resource=`arn:aws:s3:::${receipt.bucket}/${receipt.key}`;
 const allowedBy=[...attachedDocuments,...inlineDocuments].filter(row=>allows(row.document,resource,receipt.versionId))
   .map((row:any)=>row.policyName);
 return[kind,{resource,versionId:receipt.versionId,sha256:receipt.sha256,allowedBy,allowed:allowedBy.length>0}];}));
assert(Object.values(required).every((item:any)=>item.allowed===false),
  'diagnosis changed: at least one target ZIP is now allowed');
const lambda:any={};
for(const kind of ['controller','observer','dispatcher']){const name=`adaptive-rho-dev-scientific-${kind}`;
 const versions=cli(['lambda','list-versions-by-function','--function-name',name]).Versions
   .filter((value:any)=>value.Version!=='$LATEST');
 assert(versions.length>0);const latest=versions.sort((a:any,b:any)=>Number(b.Version)-Number(a.Version))[0];
 const current=cli(['lambda','get-function','--function-name',name]);
 const qualified=cli(['lambda','get-function','--function-name',name,'--qualifier',latest.Version]);
 lambda[kind]={functionArn:current.Configuration.FunctionArn,latestVersion:latest.Version,
   latestQualifiedArn:qualified.Configuration.FunctionArn,latestCodeSha256:qualified.Configuration.CodeSha256,
   latestState:qualified.Configuration.State,latestLastUpdateStatus:qualified.Configuration.LastUpdateStatus};}
const evidence={schemaVersion:'research-fast-path.step5-registered-hosts-rollback-diagnostic.1',
  observedAt:new Date().toISOString(),stackName:stack,stackStatus:stackRead.StackStatus,
  roleArn:stackRead.RoleARN,changeSetName:changeSet,changeSetStatus:'NOT_FOUND_AFTER_EXECUTION',
  changeSetExecutionStatus:'UNAVAILABLE_AFTER_EXECUTION',liveTemplateSha256:hash(liveTemplate),
  proposedTemplateSha256:hash(proposedTemplate),standardViewSha256:durableReview.standardViewHash,
  detailedViewSha256:durableReview.detailedViewHash,requiredZipPermissions:required,
  failureEvents:failed.map((event:any)=>({timestamp:event.Timestamp,logicalResourceId:event.LogicalResourceId,
    resourceType:event.ResourceType,status:event.ResourceStatus,reason:event.ResourceStatusReason})),
  registeredResources:summaries.filter((row:any)=>/ScientificV2(?:Controller|Observer|Dispatcher)/.test(row.LogicalResourceId))
    .map((row:any)=>({logicalResourceId:row.LogicalResourceId,physicalResourceId:row.PhysicalResourceId,
      resourceType:row.ResourceType,status:row.ResourceStatus})),lambda,
  executionRolePolicies:attachedDocuments.map((row:any)=>({policyName:row.policyName,policyArn:row.policyArn,
    defaultVersionId:row.defaultVersionId,documentSha256:hash(row.document)})),
  inlinePolicyHashes:inlineDocuments.map((row:any)=>({policyName:row.policyName,documentSha256:hash(row.document)})),
  conclusion:'rollback was caused by missing exact s3:GetObjectVersion permissions for all three newly published registered-host ZIP versions',
  rollbackWriteRequired:false,awsWrites:0};
const bytes=Buffer.from(redact(evidence)),digest=sha(bytes);
mkdirSync(out,{recursive:true});writeFileSync(join(out,digest.slice(7)+'.json'),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,evidenceSha256:digest,stackStatus:stackRead.StackStatus,
  liveTemplateSha256:evidence.liveTemplateSha256,proposedTemplateSha256:evidence.proposedTemplateSha256,
  requiredZipPermissions:required,rollbackWriteRequired:false,awsWrites:0}));
