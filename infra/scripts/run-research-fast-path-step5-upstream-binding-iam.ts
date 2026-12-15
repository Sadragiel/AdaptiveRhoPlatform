/** Exact one-shot managed-policy renewal for the approved upstream-binding recovery. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const profile='adaptive-rho-deploy',region='us-east-1';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const proposal=join(base,recoveryV6?'step5-log-options-recovery-proposal-v6-attempt2-20261012':'step5-upstream-binding-recovery-proposal-v5-20261011');
const out=join(base,recoveryV6?'step5-log-options-iam-execution-20261012':'step5-upstream-binding-iam-execution-20261011');
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly',
 'AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'] as const;
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const canonical=(v:unknown)=>Buffer.from(JSON.stringify(v,null,2)+'\n');
const hydrate=(v:unknown)=>JSON.parse(JSON.stringify(v).replaceAll('<ACCOUNT_ID>',account));
const redact=(v:unknown)=>JSON.parse(JSON.stringify(v).replaceAll(account,'<ACCOUNT_ID>'));
const load=(name:string)=>JSON.parse(readFileSync(join(proposal,name),'utf8'));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p),`durable record exists: ${name}`);const b=canonical(redact(v));writeFileSync(p,b,{flag:'wx'});return sha(b);};

assert.equal(sha(readFileSync(join(proposal,'manifest.json'))),recoveryV6?'sha256:ebf868dbdbd03517e3dd98cc43d1ac40f0a6c2a18ed1edf7787a40c2d4a01cdc':'sha256:aeff69fba42d8e674e6f5f270213482f07dc32da4c312984f1f77074d8f95c9e');
assert.equal(sha(readFileSync(join(proposal,'packet.json'))),recoveryV6?'sha256:dd7c707ab8b6f75deb40d44049de505837819298cbb303f87839e8be6e0e5ed1':'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd');
const packet=load('packet.json');assert.equal(packet.approvalId,recoveryV6?'RESEARCH-FAST-PATH-STEP5-LOG-OPTIONS-REPAIR-AND-E2E-20261012':'RESEARCH-FAST-PATH-STEP5-UPSTREAM-BINDING-REPAIR-AND-E2E-20261011');
mkdirSync(out,{recursive:false});
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
save('preflight.json',{at:new Date().toISOString(),approvalId:packet.approvalId,policies:names,awsWrites:0});
let writes=0;
for(const name of names){
 const arn=`arn:aws:iam::${account}:policy/${name}`,before=hydrate(load(`${name}.before.redacted.json`)),after=hydrate(load(`${name}.after.redacted.json`));
 const meta=cli(['iam','get-policy','--policy-arn',arn]).Policy;
 assert.equal(meta.DefaultVersionId,packet.policyArtifacts[name].beforeDefaultVersion,`${name} default version drift`);
 const current=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;
 assert.deepEqual(current,before,`${name} document drift`);
 const versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;assert.equal(versions.length,5,`${name} version count drift`);
 const oldest=versions.filter((v:any)=>!v.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate))[0];assert(oldest);
 const deleteIntent=save(`${name}.delete.intent.json`,{operation:'DeletePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:oldest.VersionId,at:new Date().toISOString()});
 cli(['iam','delete-policy-version','--policy-arn',arn,'--version-id',oldest.VersionId]);writes++;assert(writes<=8);
 save(`${name}.delete.ack.json`,{operation:'DeletePolicyVersion',versionId:oldest.VersionId,intentHash:deleteIntent,at:new Date().toISOString(),awsWrites:writes});
 const createIntent=save(`${name}.create.intent.json`,{operation:'CreatePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,afterSha256:packet.policyArtifacts[name].afterSha256,setAsDefault:true,at:new Date().toISOString()});
 const created=cli(['iam','create-policy-version','--policy-arn',arn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;writes++;assert(writes<=8);assert(created.IsDefaultVersion);
 const checkMeta=cli(['iam','get-policy','--policy-arn',arn]).Policy,check=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',created.VersionId]).PolicyVersion.Document;
 assert.equal(checkMeta.DefaultVersionId,created.VersionId);assert.deepEqual(check,after,`${name} post-write mismatch`);
 save(`${name}.create.ack.json`,{operation:'CreatePolicyVersion',versionId:created.VersionId,intentHash:createIntent,afterSha256:packet.policyArtifacts[name].afterSha256,exactReadback:true,at:new Date().toISOString(),awsWrites:writes});
}
const completionHash=save('completion.json',{approvalId:packet.approvalId,campaignId:packet.campaignId,policies:names,exactReadback:true,awsWrites:writes,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',completionHash,awsWrites:writes},null,2));
