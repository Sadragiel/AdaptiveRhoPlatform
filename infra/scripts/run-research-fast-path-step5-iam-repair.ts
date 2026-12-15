/** Exact, one-shot IAM phase for the approved Step 5 V2 recovery packet. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..');
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/,'explicit account binding required');
const profile='adaptive-rho-deploy',region='us-east-1';
const proposal=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-runtime-iam-repair-proposal-v2-20261011');
const out=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-runtime-iam-repair-execution-20261011');
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
 'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly',
 'AdaptiveRhoPlatformScientificRuntimeInventoryReadOnly'] as const;
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const canonical=(value:unknown)=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const hydrate=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll('<ACCOUNT_ID>',account));
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const read=(name:string)=>JSON.parse(readFileSync(join(proposal,name),'utf8'));
const cli=(input:string[])=>{const raw=execFileSync('aws',[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{
 encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();
 return raw?JSON.parse(raw):{};};
const saveNew=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path),`durable record already exists: ${name}`);const bytes=canonical(redact(value));writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const same=(actual:unknown,expected:unknown,label:string)=>assert.deepEqual(actual,expected,label);

assert.equal(sha(readFileSync(join(proposal,'manifest.json'))),'sha256:b3dc2d6c4650e2cbe4e498de008ad793430411f5bb82e1c791d33d06ad34f3e1');
assert.equal(sha(readFileSync(join(proposal,'packet.json'))),'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be');
assert.equal(sha(readFileSync(join(proposal,'source-inventory.json'))),'sha256:cf5484507eb52a6cfcac427b6691ea5c9a1548d1d49a1946aca09cf0bb788fe0');
const packet=read('packet.json');
assert.equal(packet.approvalId,'RESEARCH-FAST-PATH-STEP5-RUNTIME-IAM-REPAIR-AND-E2E-20261011-V2');
assert.equal(packet.limits.iamWrites,10);

const identity=cli(['sts','get-caller-identity']);
assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const inspectionArn=`arn:aws:iam::${account}:policy/AdaptiveRhoObservationPolicyInspection`;
const inspection=cli(['iam','get-policy','--policy-arn',inspectionArn]).Policy;
const inspectionDocument=cli(['iam','get-policy-version','--policy-arn',inspectionArn,'--version-id',inspection.DefaultVersionId]).PolicyVersion.Document;
const lifecycle=inspectionDocument.Statement.find((row:any)=>row.Sid==='RenewExactStep5CampaignPolicies');
assert(lifecycle,'missing renewed Step 5 lifecycle statement');
same(new Set(lifecycle.Action),new Set(['iam:GetPolicy','iam:GetPolicyVersion','iam:ListPolicyVersions','iam:CreatePolicyVersion','iam:SetDefaultPolicyVersion','iam:DeletePolicyVersion']),'lifecycle actions drift');
same(new Set(lifecycle.Resource),new Set(names.map(name=>`arn:aws:iam::${account}:policy/${name}`)),'lifecycle resources drift');

mkdirSync(out,{recursive:false});
saveNew('preflight.redacted.json',{schemaVersion:'research-fast-path.step5-iam-execution-preflight.1',at:new Date().toISOString(),
 approvalId:packet.approvalId,callerRole:'AdaptiveRhoPlatformDeploymentRole',inspectionPolicy:{defaultVersionId:inspection.DefaultVersionId,
 documentHash:sha(canonical(redact(inspectionDocument)))},awsWrites:0});

let writes=0;
for(const name of names){
 const arn=`arn:aws:iam::${account}:policy/${name}`;
 const before=hydrate(read(`${name}.before.redacted.json`)),after=hydrate(read(`${name}.after.redacted.json`));
 const meta=cli(['iam','get-policy','--policy-arn',arn]).Policy;
 const current=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;
 same(current,before,`${name} default document drift`);
 const versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;
 assert(versions.length>=1&&versions.length<=5,`${name} invalid version count`);
 let deletedVersionId: string|undefined;
 if(versions.length===5){
  const candidates=versions.filter((row:any)=>!row.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate));
  assert(candidates.length>0,`${name} has no deletable version`);const selectedVersionId=String(candidates[0].VersionId);deletedVersionId=selectedVersionId;
  const intentHash=saveNew(`${name}.delete.intent.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'intent',operation:'DeletePolicyVersion',policy:name,
   policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:deletedVersionId,at:new Date().toISOString()});
  cli(['iam','delete-policy-version','--policy-arn',arn,'--version-id',selectedVersionId]);writes++;assert(writes<=10);
  saveNew(`${name}.delete.ack.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'ack',operation:'DeletePolicyVersion',policy:name,
   versionId:deletedVersionId,intentHash,at:new Date().toISOString(),awsWrites:writes});
 }
 const createIntentHash=saveNew(`${name}.create.intent.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'intent',operation:'CreatePolicyVersion',policy:name,
  policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,beforeDefaultVersionId:meta.DefaultVersionId,afterDocumentSha256:packet.policyArtifacts[name].afterSha256,
  setAsDefault:true,at:new Date().toISOString()});
 const created=cli(['iam','create-policy-version','--policy-arn',arn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;
 writes++;assert(writes<=10);assert.equal(created.IsDefaultVersion,true);
 const readMeta=cli(['iam','get-policy','--policy-arn',arn]).Policy;assert.equal(readMeta.DefaultVersionId,created.VersionId);
 const readDocument=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',created.VersionId]).PolicyVersion.Document;
 same(readDocument,after,`${name} post-write document mismatch`);
 saveNew(`${name}.create.ack.json`,{schemaVersion:'research-fast-path.step5-iam-call.1',kind:'ack',operation:'CreatePolicyVersion',policy:name,
  versionId:created.VersionId,deletedVersionId,createIntentHash,afterDocumentSha256:packet.policyArtifacts[name].afterSha256,
  exactReadback:true,at:new Date().toISOString(),awsWrites:writes});
}
const completion={schemaVersion:'research-fast-path.step5-iam-repair-completion.1',approvalId:packet.approvalId,campaignId:packet.campaignId,
 policies:names.map(name=>({name,afterDocumentSha256:packet.policyArtifacts[name].afterSha256})),exactReadback:true,awsWrites:writes,at:new Date().toISOString()};
const completionHash=saveNew('completion.json',completion);
console.log(JSON.stringify({status:'PASS',completionHash,awsWrites:writes,policies:names},null,2));
