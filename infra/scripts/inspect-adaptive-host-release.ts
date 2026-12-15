/** ADAPTIVE-HOST-RELEASE-PREPARE read-only gate. No writes or alternate roles.
 * First failed AWS call stops, including an inspection AccessDenied. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {inspectAdaptiveFoundationReadback} from '../lib/adaptive-foundation-template.js';
import {foundationImagePins} from '../lib/adaptive-foundation-release.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),
 directory=join(artifacts,'adaptive-host-release-preflight-'+randomUUID()),
 baseline=process.argv[2],rights=process.argv[3];
mkdirSync(directory);let account='',operation='local',calls=0,request:unknown;
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name+'.json'),scrub(v),{flag:'wx'});
const load=(path:string)=>JSON.parse(readFileSync(join(artifacts,path),'utf8').replaceAll('<ACCOUNT_ID>',account));
const allowed=new Set(['sts:get-caller-identity','dynamodb:query','lambda:get-function','lambda:get-function-concurrency',
 'lambda:get-alias','lambda:get-function-url-config','iam:get-role','iam:list-role-policies',
 'iam:list-attached-role-policies','ecs:describe-task-definition']);
function read(args:string[]){operation=args.slice(0,2).join(':');request=args;assert(allowed.has(operation));assert(++calls<=20);
 return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
  {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:8e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 assert.equal(process.argv.length,4);assert.match(baseline,/^adaptive-baseline-[a-f0-9-]{36}$/);
 assert.match(rights,/^adaptive-foundation-rights-[a-f0-9-]{36}$/);console.log(JSON.stringify({directory,readOnly:true}));
 const id=read(['sts','get-caller-identity']);account=id.Account;assert.match(account,/^\d{12}$/);
 assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',id);
 for(const [folder,key]of [[baseline,'completedAt'],[rights,'at']]){
  const age=Date.now()-Date.parse(load(folder+'/complete.json')[key]);assert(age>=0&&age<1800000,'refresh read-only baseline/rights');
 }
 const inspection=load(rights+'/deployment-managed-AdaptiveRhoPlatformAdaptiveBaselineReadOnly.json').PolicyVersion;
 assert(inspection.IsDefaultVersion);assert.deepEqual(inspection.Document,
  JSON.parse(readFileSync(join(root,'docs/aws/step14b-adaptive-host-release-inspection-policy.json'),'utf8').replaceAll('<ACCOUNT_ID>',account)),
  'inspection policy differs from the approved repair');
 const live=load(baseline+'/ExecutionPlane-template.json'),previous=load('adaptive-foundation-release-20260917/template.redacted.json');
 assert.deepEqual(live,previous,'foundation template drift');
 const control=load(baseline+'/ControlPlane-template.json');
 assert.deepEqual(control,load('adaptive-baseline-ef890666-29fe-4c5e-ad0e-9c32170411ad/ControlPlane-template.json'),'control template drift');
 // A partition query, rather than selected GetItem calls, detects even partially
 // created campaigns. It reads only the two approved names; never scans a table.
 for(const pk of ['SCIENTIFIC_CAMPAIGN#v2-adaptive-acceptance-20260917','ADAPTIVE_CAMPAIGN#adaptive-acceptance-20260917']){
  const response=read(['dynamodb','query','--table-name','adaptive-rho-dev-control-metadata',
   '--key-condition-expression','#pk = :pk','--expression-attribute-names',JSON.stringify({'#pk':'pk'}),
   '--expression-attribute-values',JSON.stringify({':pk':{S:pk}}),'--projection-expression','#pk','--consistent-read','--limit','1','--no-paginate']);
  save(pk.startsWith('SCIENTIFIC')?'parent-name':'adaptive-name',{pk,response});
  assert.equal(response.Count,0,'approved campaign name already used');assert.equal(response.Items?.length??0,0);assert(!response.LastEvaluatedKey);
 }
 const fn='adaptive-rho-dev-adaptive-gateway',alias=read(['lambda','get-alias','--function-name',fn,'--name','worker-ingress']),
  getFunction=(qualifier?:string)=>read(['lambda','get-function','--function-name',fn,...(qualifier?['--qualifier',qualifier]:[]),
   '--query','{Configuration:Configuration,Code:{ResolvedImageUri:Code.ResolvedImageUri}}']),
  role=read(['iam','get-role','--role-name','adaptive-rho-dev-adaptive-worker']).Role,
  resources=load(baseline+'/ExecutionPlane-resources.json'),taskArn=resources.find((r:any)=>r.LogicalResourceId==='AdaptiveWorkerTask').PhysicalResourceId,
  snapshot={gateway:getFunction(),version:getFunction(alias.FunctionVersion),alias,
   concurrency:read(['lambda','get-function-concurrency','--function-name',fn]),
   url:read(['lambda','get-function-url-config','--function-name',fn,'--qualifier','worker-ingress']),workerRole:role,
   workerInlinePolicies:read(['iam','list-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).PolicyNames,
   workerAttachedPolicies:read(['iam','list-attached-role-policies','--role-name','adaptive-rho-dev-adaptive-worker']).AttachedPolicies,
   task:read(['ecs','describe-task-definition','--task-definition',taskArn]).taskDefinition};
 save('foundation-snapshot',snapshot);
 const readback=inspectAdaptiveFoundationReadback(account,{host:foundationImagePins.host.platform,worker:foundationImagePins.worker.platform},snapshot);
 assert.deepEqual(readback,load('adaptive-foundation-release-20260917/verified.json').readback,'foundation identity drift');
 save('complete',{at:new Date().toISOString(),calls,readOnly:true,awsWrites:0,baseline,rights,readback,
  approvedCampaignNamesUnused:true,executeAuthorized:false,launchAuthorized:false});
 console.log(JSON.stringify({directory,calls,complete:true,awsWrites:0}));
}catch(e:any){const failure={at:new Date().toISOString(),operation,request,calls,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};
 save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;}
