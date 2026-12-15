/** Narrow read-only check of the remaining ControlPlane parent and campaign routing. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const out=join(source,'step4-active-parent-routing-inspection-20261011');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',campaign='v2-adaptive-e2e-20261009125600';
const stack='AdaptiveRhoPlatform-dev-ControlPlane';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const receipt=readFileSync(join(source,
  'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery/completion.json'));
assert.equal(sha(receipt),'sha256:fe992dbbb398d59eb441a3e480117b1dbae17a1536687e188d2d9eaec0f6c23f');
const hosts=JSON.parse(receipt.toString('utf8').replaceAll('<ACCOUNT_ID>',account));
const newDispatcher=hosts.qualifiedVersions.dispatcher;
assert.equal(newDispatcher,`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:7`);
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,
      stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return raw.trim()?JSON.parse(raw):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);
assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-parent-route-inspect','--duration-seconds','900']).Credentials;
assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,
  AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,AWS_SESSION_TOKEN:c.SessionToken};
const found=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
assert.equal(found.StackStatus,'UPDATE_COMPLETE');
const body=cli(['cloudformation','get-template','--stack-name',stack,
  '--template-stage','Original'],env).TemplateBody;
const template=typeof body==='string'?JSON.parse(body):body;
const parent=template.Resources.ScientificV2Workflow80641A01;
const policy=template.Resources.ScientificV2RoleDefaultPolicy9858D04E;
assert.equal(parent.Type,'AWS::StepFunctions::StateMachine');
assert.equal(policy.Type,'AWS::IAM::Policy');
const parts=parent.Properties.DefinitionString['Fn::Join'][1];
assert(Array.isArray(parts));
const joined=parts.map((v:unknown)=>typeof v==='string'?v:'INTRINSIC').join('');
const definition=JSON.parse(joined);
const stages=['Generation','Evaluation','Training','Selection'];
const references=stages.map(stage=>definition.States[`Dispatch${stage}`].Parameters.FunctionName);
const grants=policy.Properties.PolicyDocument.Statement
  .filter((s:any)=>Array.isArray(s.Resource)&&s.Action?.includes('lambda:InvokeFunction'));
const oldDispatcher=`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:6`;
const route=op(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata',
  '--key',JSON.stringify({pk:{S:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`},sk:{S:'BINDING'}}),
  '--consistent-read']);
const evidence={schemaVersion:'research-fast-path.parent-routing-readonly.1',at:new Date().toISOString(),
  stack,stackStatus:found.StackStatus,templateSha256:hash(template),campaign,
  registeredHostsCompletionSha256:sha(receipt),
  parentDispatcherReferences:{old:references.filter((v:string)=>v===oldDispatcher).length,
    new:references.filter((v:string)=>v===newDispatcher).length,
    other:references.filter((v:string)=>![oldDispatcher,newDispatcher].includes(v)).length},
  parentInvokeGrantReferences:{old:grants.filter((v:any)=>v.Resource.includes(oldDispatcher)).length,
    new:grants.filter((v:any)=>v.Resource.includes(newDispatcher)).length},
  routingRowPresent:Boolean(route.Item),routingRowHash:route.Item?hash(route.Item):null,
  awsWrites:0};
const redacted=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
assert(!redacted.includes(account));
const digest=sha(redacted);mkdirSync(out,{recursive:true});
const fd=openSync(join(out,digest.slice(7)+'.json'),'wx',0o600);
try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({evidenceSha256:digest,...evidence,account:undefined}));
