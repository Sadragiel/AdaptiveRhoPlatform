/** One-shot managed-policy renewal for a qualified packet. Every mutation has
 * a durable intent and exact readback. No mutation is automatically retried. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,openSync,closeSync,fsyncSync,readFileSync,readdirSync,statSync,writeSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [packetRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
assert(packetRelative&&!packetRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(packetRelative));
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;};
const packetBytes=readFileSync(within(packetRelative)),sha=(value:Uint8Array|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const packetHash=sha(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8'))),account=packet.context.account;
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,account);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
const matrixBytes=readFileSync(within(packet.artifacts.iamMatrix.path));assert.equal(sha(matrixBytes),packet.artifacts.iamMatrix.sha256);const matrix=JSON.parse(matrixBytes.toString('utf8'));
const qualificationRoot=dirname(dirname(within(packet.artifacts.iamMatrix.path)));
const definitions=[
 ['AdaptiveRhoScientificCampaignOperatorDev','operator'],
 ['AdaptiveRhoPlatformCampaignRenewalReadOnly','renewalReadOnly'],
 ['AdaptiveRhoPlatformCampaignRenewalPublication','renewalPublication'],
 ['AdaptiveRhoPlatformAdaptiveBaselineReadOnly','adaptiveBaselineReadOnly'],
] as const;
const hydrate=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll('<ACCOUNT_ID>',account)),redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const cli=(args:string[])=>{const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return text?JSON.parse(text):{};};
const out=resolve(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'managed-iam');assert(!existsSync(out));mkdirSync(out,{recursive:true});
const save=(name:string,value:unknown)=>{const p=join(out,name);assert(!existsSync(p));const fd=openSync(p,'wx',0o600),body=JSON.stringify(redact(value),null,2)+'\n';try{writeSync(fd,body);fsyncSync(fd);}finally{closeSync(fd);}return sha(body);};

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
for(const stack of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'])assert.equal(cli(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,[]);assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns,[]);
for(const name of ['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'])assert.deepEqual(cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','20']).executions,[]);
for(const prefix of ['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#']){const row=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+packet.context.campaignId},sk:{S:prefix.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE'}}),'--consistent-read']);assert.equal(row.Item,undefined,`target identity exists: ${prefix}`);}
for(const name of ['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd']){const b=cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget;assert(Number(b.CalculatedSpend.ActualSpend.Amount)<Number(b.BudgetLimit.Amount),`budget exceeded: ${name}`);}
save('preflight.json',{packetHash,campaignId:packet.context.campaignId,stacks:'UPDATE_COMPLETE',ecs:'IDLE',workflows:'IDLE',targetIdentity:'ABSENT',budgets:'PASS',awsWrites:0,at:new Date().toISOString()});
const liveBefore=Object.fromEntries(definitions.map(([name])=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;return[name,document];}));
const baselineCandidates=readdirSync(qualificationRoot).map(name=>join(qualificationRoot,name)).filter(path=>statSync(path).isDirectory()&&/live-policy-baseline(?:-|$)/.test(path));
const baseline=baselineCandidates.find(path=>definitions.every(([name])=>{const file=join(path,`${name}.before.redacted.json`);return existsSync(file)&&JSON.stringify(hydrate(JSON.parse(readFileSync(file,'utf8'))))===JSON.stringify(liveBefore[name]);}));
assert(baseline,'no immutable policy baseline exactly matches current live defaults');
save('baseline.json',{directory:baseline.slice(root.length+1).replaceAll('\\','/'),exactLiveMatch:true});
let writes=0;
for(const [name,key] of definitions){const arn=`arn:aws:iam::${account}:policy/${name}`,before=hydrate(JSON.parse(readFileSync(join(baseline,`${name}.before.redacted.json`),'utf8'))),after=matrix[key];assert(after);
 const meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,current=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;assert.deepEqual(current,before,`${name} default document drift`);
 const versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;assert(versions.length>=1&&versions.length<=5);let deletedVersionId:string|undefined;
 if(versions.length===5){const old=versions.filter((x:any)=>!x.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate))[0];assert(old);deletedVersionId=String(old.VersionId);const intent=save(`${name}.delete.intent.json`,{operation:'DeletePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:deletedVersionId,at:new Date().toISOString()});cli(['iam','delete-policy-version','--policy-arn',arn,'--version-id',deletedVersionId]);writes++;assert(writes<=8);assert(!cli(['iam','list-policy-versions','--policy-arn',arn]).Versions.some((x:any)=>x.VersionId===deletedVersionId));save(`${name}.delete.ack.json`,{intent,versionId:deletedVersionId,exactReadback:true,awsWrites:writes});}
 const afterSha256=sha(Buffer.from(JSON.stringify(after))),intent=save(`${name}.create.intent.json`,{operation:'CreatePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,beforeDefaultVersionId:meta.DefaultVersionId,afterSha256,setAsDefault:true,at:new Date().toISOString()});
 const created=cli(['iam','create-policy-version','--policy-arn',arn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;writes++;assert(writes<=8);const newMeta=cli(['iam','get-policy','--policy-arn',arn]).Policy,newDoc=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',created.VersionId]).PolicyVersion.Document;assert.equal(newMeta.DefaultVersionId,created.VersionId);assert.deepEqual(newDoc,after);save(`${name}.create.ack.json`,{intent,versionId:created.VersionId,deletedVersionId,afterSha256,exactReadback:true,awsWrites:writes});
}
const completionSha256=save('completion.json',{schemaVersion:'research-fast-path.qualified-managed-iam-completion.1',packetHash,campaignId:packet.context.campaignId,policies:definitions.map(x=>x[0]),awsWrites:writes,exactReadback:true,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',campaignId:packet.context.campaignId,completionSha256,awsWrites:writes},null,2));
