/** Read-only diagnosis of the failed Step 5 upstream binding resolution. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {readScientificUpstreamRegistryItemV2,parseScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {makeRegisteredScientificUpstreamV2} from '../lib/scientific-upstream-host-v2.js';

assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';assert.match(account,/^\d{12}$/);
const campaign='v2-adaptive-e2e-20261011185603',parent=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`,
 child=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-launch:launch-f9edd253336be1ac188a7cc1006ae7a56044aff5d3416a52a3db9b79a2009210`;
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const sha=(v:string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
async function main(){
const caller=cli(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const fn=cli(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-controller:7']),vars=fn.Configuration.Environment.Variables;
assert.equal(fn.Configuration.FunctionArn,`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:7`);
const profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);assert.equal(profile.campaignId,campaign);
const row=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`},sk:{S:'BINDING'}}),'--consistent-read']).Item;
assert(row);const document=Object.fromEntries(Object.entries(row).map(([k,v]:[string,any])=>[k,v.S??Number(v.N)]));
const binding=readScientificUpstreamRegistryItemV2(profile,document);assert.equal(binding.launch.controllerArn,fn.Configuration.FunctionArn);
const roleName=fn.Configuration.Role.split('/').at(-1);assert.equal(roleName,'adaptive-rho-dev-scientific-controller');
const role=cli(['iam','get-role','--role-name',roleName]),inlineNames=cli(['iam','list-role-policies','--role-name',roleName]).PolicyNames,arr=(v:any):any[]=>Array.isArray(v)?v:[v];
const inlinePolicies=Object.fromEntries(inlineNames.map((name:string)=>[name,cli(['iam','get-role-policy','--role-name',roleName,'--policy-name',name]).PolicyDocument]));
const attached=cli(['iam','list-attached-role-policies','--role-name',roleName]).AttachedPolicies,
 managedPolicies=Object.fromEntries(attached.map((p:any)=>{const metadata=cli(['iam','get-policy','--policy-arn',p.PolicyArn]).Policy,
  document=cli(['iam','get-policy-version','--policy-arn',p.PolicyArn,'--version-id',metadata.DefaultVersionId]).PolicyVersion.Document;
  return[p.PolicyName,{policyArn:p.PolicyArn,defaultVersionId:metadata.DefaultVersionId,document}];}));
const policyEntries=[...Object.entries(inlinePolicies).map(([name,document])=>[name,{document}] as const),...Object.entries(managedPolicies)];
const routeStatements=policyEntries.flatMap(([name,value]:any)=>value.document.Statement.filter((s:any)=>arr(s.Action).includes('dynamodb:GetItem')).map((s:any)=>({name,statement:s})));
assert(routeStatements.some((x:any)=>arr(x.statement.Resource).includes(`arn:aws:dynamodb:${region}:${account}:table/adaptive-rho-dev-control-metadata`)&&
 arr(x.statement.Condition?.['ForAllValues:StringEquals']?.['dynamodb:LeadingKeys']).includes(`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`)),'runtime route permission absent');
const parentDescription=cli(['stepfunctions','describe-execution','--execution-arn',parent]),childDescription=cli(['stepfunctions','describe-execution','--execution-arn',child]);
assert.equal(childDescription.status,'FAILED');assert.equal(childDescription.error,'ScientificLaunchUnconfirmed');
const childEvents=cli(['stepfunctions','get-execution-history','--execution-arn',child,'--max-results','100','--reverse-order']).events,
 scheduled=childEvents.find((e:any)=>e.type==='TaskScheduled'&&e.taskScheduledEventDetails?.resourceType==='lambda'&&e.taskScheduledEventDetails?.resource==='invoke'),
 scheduledParameters=JSON.parse(scheduled.taskScheduledEventDetails.parameters),childInput=scheduledParameters.Payload;
const handler=makeRegisteredScientificUpstreamV2('controller',vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,
 ()=>({read:async()=>structuredClone(document),close(){}}),()=>async()=>({accepted:true}),()=>Math.floor(new Date(childDescription.startDate).getTime()/1000)+1);
const replay=await handler(childInput,{functionVersion:'7',invokedFunctionArn:fn.Configuration.FunctionArn,getRemainingTimeInMillis:()=>30000} as any);assert.deepEqual(replay,{accepted:true});
const childFailures=childEvents
 .filter((e:any)=>/Failed|TimedOut|Aborted/.test(e.type)).map((e:any)=>({timestamp:e.timestamp,type:e.type,id:e.id,previousEventId:e.previousEventId,
  executionFailedEventDetails:e.executionFailedEventDetails,taskFailedEventDetails:e.taskFailedEventDetails,lambdaFunctionFailedEventDetails:e.lambdaFunctionFailedEventDetails}));
const controllerLogs=cli(['logs','filter-log-events','--log-group-name','/aws/lambda/adaptive-rho-dev-scientific-controller','--start-time','1791745000000','--limit','50']).events
 .map((e:any)=>({timestamp:e.timestamp,message:String(e.message).replace(/[A-Z0-9]{24,}/g,'<REDACTED>')}));
const tasks=Object.fromEntries(['RUNNING','PENDING'].map(status=>[status,cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]).taskArns]));assert.deepEqual(tasks,{RUNNING:[],PENDING:[]});
const evidence={schemaVersion:'research-fast-path.step5-upstream-binding-diagnostic.1',observedAt:new Date().toISOString(),callerArn:caller.Arn,campaign,
 parent:{executionArn:parentDescription.executionArn,status:parentDescription.status,startDate:parentDescription.startDate},
 child:{executionArn:childDescription.executionArn,status:childDescription.status,error:childDescription.error,cause:childDescription.cause,startDate:childDescription.startDate,stopDate:childDescription.stopDate,failures:childFailures},
 controller:{functionArn:fn.Configuration.FunctionArn,codeSha256:fn.Configuration.CodeSha256,roleArn:fn.Configuration.Role,state:fn.Configuration.State,lastUpdateStatus:fn.Configuration.LastUpdateStatus,
  profileHash:vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,profile,bindingDigest:document.digest,localExactBindingValidation:true,exactEventReplay:true,logs:controllerLogs},
 runtimeIam:{roleName,roleId:role.Role.RoleId,inlinePolicyNames:inlineNames,attachedPolicies:managedPolicies,routeStatements},ecsTasks:tasks,awsWrites:0};
const directory=join(root,'artifacts/research-fast-path/20261009-simplified-path',`step5-upstream-binding-diagnostic-${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')}`);mkdirSync(directory,{recursive:false});
const raw=redact(evidence),path=join(directory,'diagnostic.redacted.json'),fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({status:'PASS_READ_ONLY_DIAGNOSTIC',directory:relative(root,directory).replaceAll('\\','/'),evidenceHash:sha(raw),localExactBindingValidation:true,exactEventReplay:true,childStatus:childDescription.status,awsWrites:0},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
