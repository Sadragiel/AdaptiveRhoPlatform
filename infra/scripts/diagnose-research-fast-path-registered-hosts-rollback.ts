/** Read-only, post-rollback diagnosis of one approved active-host change set. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const stage=join(root,'artifacts/research-fast-path/20261009-simplified-path',
  'step4-six-stage-execution-20261010/active-registered-hosts');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
const name='research-fast-path-registered-hosts-11179412707239ef';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>sha(JSON.stringify(v));
const intentBytes=readFileSync(join(stage,'execute-intent.json'));
const ackBytes=readFileSync(join(stage,'execute-ack.json'));
assert.equal(sha(intentBytes),'sha256:172bdf9004c098ae552a96a242d594bdf212b56850ef5b1670f8c16120f9fdf2');
assert.equal(sha(ackBytes),'sha256:e70516f12b90ea97202cc21fa2ac934fa979cb3484ed4d4554a08774bd565875');
const intent=JSON.parse(intentBytes.toString('utf8'));
assert.equal(intent.name,name);
const after=new Date(intent.at).getTime()-30000;
function cli(args:string[],env:NodeJS.ProcessEnv=process.env){
  const raw=execFileSync('aws',[...args,'--region',region,'--output','json','--no-cli-pager'],
    {encoding:'utf8',timeout:90000,maxBuffer:32e6,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...env,AWS_MAX_ATTEMPTS:'1'}});
  return raw.trim()?JSON.parse(raw):{};
}
const op=(args:string[])=>cli([...args,'--profile','adaptive-rho-deploy']);
const caller=op(['sts','get-caller-identity']);
assert.equal(caller.Account,account);
assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const c=op(['sts','assume-role','--role-arn',
  `arn:aws:iam::${account}:role/cdk-hnb659fds-deploy-role-${account}-${region}`,
  '--role-session-name','step4-hosts-rollback-diagnostic','--duration-seconds','900']).Credentials;
assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);
const env={...process.env,AWS_ACCESS_KEY_ID:c.AccessKeyId,AWS_SECRET_ACCESS_KEY:c.SecretAccessKey,
  AWS_SESSION_TOKEN:c.SessionToken};
const state=cli(['cloudformation','describe-stacks','--stack-name',stack],env).Stacks[0];
assert.equal(state.StackStatus,'UPDATE_ROLLBACK_COMPLETE');
const listed=cli(['cloudformation','list-stack-resources','--stack-name',stack],env).StackResourceSummaries;
const body=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original'],env).TemplateBody;
const live=typeof body==='string'?JSON.parse(body):body;
const recent=cli(['cloudformation','describe-stack-events','--stack-name',stack,'--max-items','150'],env).StackEvents
  .filter((e:any)=>new Date(e.Timestamp).getTime()>=after)
  .map((e:any)=>({at:e.Timestamp,id:e.LogicalResourceId,type:e.ResourceType,status:e.ResourceStatus,
    reason:e.ResourceStatusReason??null,token:e.ClientRequestToken??null}));
assert(recent.length>0,'execution events missing');
const related=listed.filter((r:any)=>/^(ScientificV2(Controller|Observer|Dispatcher)(Function|Version)|ScientificV2Campaign(Controller|Observer|Dispatcher)Version)/.test(r.LogicalResourceId));
const versions=[] as unknown[];
for(const r of related){
  if(r.ResourceType!=='AWS::Lambda::Version'||!r.PhysicalResourceId)continue;
  const arn=r.PhysicalResourceId;
  assert(new RegExp(`^arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-(controller|observer|dispatcher):[1-9][0-9]*$`).test(arn));
  const found=op(['lambda','get-function','--function-name',arn]);
  versions.push({id:r.LogicalResourceId,arn,state:found.Configuration?.State,
    version:found.Configuration?.Version,codeSha256:found.Configuration?.CodeSha256,
    codeImageUri:found.Code?.ImageUri??null,configHash:hash({role:found.Configuration?.Role,
      environment:found.Configuration?.Environment?.Variables,timeout:found.Configuration?.Timeout,
      memory:found.Configuration?.MemorySize,architectures:found.Configuration?.Architectures})});
}
const evidence={schemaVersion:'research-fast-path.active-registered-hosts-rollback-diagnostic.1',
  at:new Date().toISOString(),stack,changeSetName:name,
  executeIntentSha256:sha(intentBytes),executeAckSha256:sha(ackBytes),
  stackStatus:state.StackStatus,stackStatusReason:state.StackStatusReason??null,
  liveTemplateSha256:hash(live),expectedRollbackBaselineSha256:intent.beforeTemplateHash,
  liveTemplateMatchesBaseline:hash(live)===intent.beforeTemplateHash,
  relatedResources:related.map((r:any)=>({id:r.LogicalResourceId,type:r.ResourceType,
    status:r.ResourceStatus,reason:r.ResourceStatusReason??null,
    physicalId:r.PhysicalResourceId??null})),
  pinnedVersions:versions,recentEvents:recent,awsWrites:0};
const redacted=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
assert(!redacted.includes(account));
const digest=sha(redacted),dir=join(stage,'rollback-diagnostic');mkdirSync(dir,{recursive:true});
const fd=openSync(join(dir,digest.slice(7)+'.json'),'wx',0o600);
try{writeSync(fd,redacted);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({evidenceSha256:digest,stackStatus:evidence.stackStatus,
  liveTemplateMatchesBaseline:evidence.liveTemplateMatchesBaseline,
  failures:recent.filter((e:any)=>String(e.status).endsWith('_FAILED')),
  pinnedVersionCount:versions.length}));
