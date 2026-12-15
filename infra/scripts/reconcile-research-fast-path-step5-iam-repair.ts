/** Read-only reconcile of the interrupted fourth IAM call, then one-shot fifth policy repair. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);const profile='adaptive-rho-deploy',region='us-east-1';
const proposal=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-runtime-iam-repair-proposal-v2-20261011');
const out=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-runtime-iam-repair-execution-20261011');
const baseline='AdaptiveRhoPlatformAdaptiveBaselineReadOnly',runtime='AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly';
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication',baseline,runtime];
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const canonical=(value:unknown)=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const hydrate=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll('<ACCOUNT_ID>',account));
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const read=(dir:string,name:string)=>JSON.parse(readFileSync(join(dir,name),'utf8'));
const cli=(input:string[])=>{const raw=execFileSync('aws',[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{
 encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const saveNew=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path),`record exists: ${name}`);const bytes=canonical(redact(value));writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const doc=(name:string)=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy;
 return{arn,meta,document:cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document};};
const packet=read(proposal,'packet.json');assert.equal(packet.manifestHash,'sha256:b3dc2d6c4650e2cbe4e498de008ad793430411f5bb82e1c791d33d06ad34f3e1');
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);

for(const name of names.slice(0,3)){
 assert(existsSync(join(out,`${name}.create.ack.json`)),`${name} completion missing`);
 assert.deepEqual(doc(name).document,hydrate(read(proposal,`${name}.after.redacted.json`)),`${name} live drift`);
}
const baselineIntentPath=join(out,`${baseline}.create.intent.json`);assert(existsSync(baselineIntentPath));
assert(!existsSync(join(out,`${baseline}.create.ack.json`)),'baseline already acknowledged');
const baselineLive=doc(baseline),baselineAfter=hydrate(read(proposal,`${baseline}.after.redacted.json`));
assert.deepEqual(baselineLive.document,baselineAfter,'uncertain baseline call did not produce exact approved document');
const baselineIntentHash=sha(readFileSync(baselineIntentPath));
saveNew(`${baseline}.create.ack.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'ack',operation:'CreatePolicyVersion',policy:baseline,
 versionId:baselineLive.meta.DefaultVersionId,deletedVersionId:'v15',createIntentHash:baselineIntentHash,
 afterDocumentSha256:packet.policyArtifacts[baseline].afterSha256,exactReadback:true,reconciledWithoutRetry:true,at:new Date().toISOString(),awsWrites:8});

assert(!existsSync(join(out,`${runtime}.create.intent.json`)),'runtime call already attempted');
const runtimeLive=doc(runtime),runtimeBefore=hydrate(read(proposal,`${runtime}.before.redacted.json`)),runtimeAfter=hydrate(read(proposal,`${runtime}.after.redacted.json`));
assert.deepEqual(runtimeLive.document,runtimeBefore,'runtime policy default drift');
const versions=cli(['iam','list-policy-versions','--policy-arn',runtimeLive.arn]).Versions;
assert(versions.length>=1&&versions.length<=5);let writes=8,deletedVersionId:string|undefined;
if(versions.length===5){const candidates=versions.filter((row:any)=>!row.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate));
 assert(candidates.length>0);deletedVersionId=String(candidates[0].VersionId);
 const intentHash=saveNew(`${runtime}.delete.intent.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'intent',operation:'DeletePolicyVersion',policy:runtime,
  policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${runtime}`,versionId:deletedVersionId,at:new Date().toISOString()});
 cli(['iam','delete-policy-version','--policy-arn',runtimeLive.arn,'--version-id',deletedVersionId]);writes++;
 saveNew(`${runtime}.delete.ack.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'ack',operation:'DeletePolicyVersion',policy:runtime,versionId:deletedVersionId,intentHash,at:new Date().toISOString(),awsWrites:writes});}
const createIntentHash=saveNew(`${runtime}.create.intent.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'intent',operation:'CreatePolicyVersion',policy:runtime,
 policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${runtime}`,beforeDefaultVersionId:runtimeLive.meta.DefaultVersionId,
 afterDocumentSha256:packet.policyArtifacts[runtime].afterSha256,setAsDefault:true,at:new Date().toISOString()});
const created=cli(['iam','create-policy-version','--policy-arn',runtimeLive.arn,'--policy-document',JSON.stringify(runtimeAfter),'--set-as-default']).PolicyVersion;writes++;
assert(writes<=10);const runtimeRead=doc(runtime);assert.equal(runtimeRead.meta.DefaultVersionId,created.VersionId);assert.deepEqual(runtimeRead.document,runtimeAfter);
saveNew(`${runtime}.create.ack.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'ack',operation:'CreatePolicyVersion',policy:runtime,
 versionId:created.VersionId,deletedVersionId,createIntentHash,afterDocumentSha256:packet.policyArtifacts[runtime].afterSha256,exactReadback:true,at:new Date().toISOString(),awsWrites:writes});
const completion={schemaVersion:'research-fast-path.step5-iam-repair-completion.1',approvalId:packet.approvalId,campaignId:packet.campaignId,
 policies:names.map(name=>({name,afterDocumentSha256:packet.policyArtifacts[name].afterSha256})),exactReadback:true,reconciledCalls:[baseline],awsWrites:writes,at:new Date().toISOString()};
const completionHash=saveNew('completion.json',completion);
console.log(JSON.stringify({status:'PASS',completionHash,awsWrites:writes},null,2));
