/** Supplementary read-only dependency review: reconcile the two views of the
 * SAME change set and the two workflow definitions exposed by property view. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),
 prior='adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0',
 directory=join(artifacts,'adaptive-host-change-views-'+randomUUID()),
 stack='AdaptiveRhoPlatform-dev-ExecutionPlane',name='step14b-adaptive-host-67671e27985f42089547108b960974f9';
const allowed=new Set(['sts:get-caller-identity','sts:assume-role','cloudformation:describe-change-set','stepfunctions:describe-state-machine']);
let account='',calls=0,operation='local';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),
 load=(file:string)=>JSON.parse(readFileSync(join(artifacts,file),'utf8').replaceAll('<ACCOUNT_ID>',account)),
 save=(file:string,v:unknown)=>writeFileSync(join(directory,file+'.json'),scrub(v),{flag:'wx'});
function read(args:string[],env?:NodeJS.ProcessEnv){operation=args.slice(0,2).join(':');assert(allowed.has(operation));assert(++calls<=6);
 return JSON.parse(execFileSync('aws',[...args,...(env?[]:['--profile','adaptive-rho-deploy']),'--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...(env??process.env),AWS_MAX_ATTEMPTS:'1'}}));}
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
function canonical(v:any):any{return Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;}
function diff(a:any,b:any,path=''):any[]{
 if(JSON.stringify(canonical(a))===JSON.stringify(canonical(b)))return [];
 if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b))return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(k=>diff(a[k],b[k],path+'/'+k));
 return [{path,before:a,after:b,beforeType:typeof a,afterType:typeof b}];
}
try{
 assert.equal(process.argv.length,2);mkdirSync(directory);console.log(JSON.stringify({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);account=identity.Account;assert.match(account,/^\d{12}$/);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=read(['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-us-east-1`,
 '--role-session-name','adaptive-host-change-views','--duration-seconds','900']).Credentials;
 const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
 const standard=read(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--no-include-property-values'],env);save('standard',standard);
 const detailed=read(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values'],env);save('detailed',detailed);
 const earlier=load(prior+'/change-set-properties.json');
 for(const cs of [standard,detailed]){
  assert.equal(cs.ChangeSetId,earlier.ChangeSetId);assert.equal(cs.StackId,earlier.StackId);assert.equal(cs.Status,'CREATE_COMPLETE');
  assert.equal(cs.ExecutionStatus,'AVAILABLE');assert(!cs.NextToken);assert.equal(cs.IncludeNestedStacks,false);
 }
 const baseline=load(prior+'/ExecutionPlane-template.json'),proposed=load(prior+'/proposed-template.json'),
  resources=load(prior+'/ExecutionPlane-resources.json').StackResourceSummaries,workflows:any[]=[];
 for(const id of ['ScientificV2LaunchWorkflow','ScientificV2FinalizerCompanion']){
  const arn=resources.find((r:any)=>r.LogicalResourceId===id).PhysicalResourceId;
  const live=read(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);save(id,live);
  assert.equal(live.stateMachineArn,arn);assert.equal(live.status,'ACTIVE');assert.equal(live.type,'STANDARD');
  const expected=baseline.Resources[id].Properties,definition=JSON.parse(live.definition);
  assert.deepEqual(proposed.Resources[id],baseline.Resources[id]);
  const changes=diff(expected.Definition,definition);
  workflows.push({id,arn,role:live.roleArn,revisionId:live.revisionId,templateDefinitionsEqual:true,
   liveDefinitionEqualsTemplate:changes.length===0,definitionDifferences:changes,
   templateDefinitionHash:hash(expected.Definition),liveCanonicalDefinitionHash:hash(canonical(definition)),
   templateCanonicalDefinitionHash:hash(canonical(expected.Definition)),liveStringHash:contentHash(Buffer.from(live.definition)),
   liveLoggingConfiguration:live.loggingConfiguration,liveTracingConfiguration:live.tracingConfiguration});
 }
 const summary=(cs:any)=>cs.Changes.map((c:any)=>({id:c.ResourceChange.LogicalResourceId,action:c.ResourceChange.Action,replacement:c.ResourceChange.Replacement}));
 save('complete',{at:new Date().toISOString(),calls,awsWrites:0,name,prior,standard:summary(standard),detailed:summary(detailed),workflows,
  executeAuthorized:false,launchAuthorized:false});
 console.log(scrub({directory,calls,awsWrites:0,standard:summary(standard),detailed:summary(detailed),workflows}));
}catch(e:any){const failure={at:new Date().toISOString(),calls,operation,error:(e.stderr?.toString()||e.message).replace(/https?:\/\/\S+/g,'<URL_REDACTED>'),awsWrites:0,stopped:true};
 save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;}
