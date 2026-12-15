/** One-shot durable replacement of one read-only DynamoDB statement in the
 * existing campaign-renewal managed policy. No attach/detach or new policy. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const profile='adaptive-rho-deploy',region='us-east-1',policyName='AdaptiveRhoPlatformCampaignRenewalReadOnly',
 policyArn=`arn:aws:iam::${account}:policy/${policyName}`,
 source=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-validator-iam-recovery-proposal-20261106/AdaptiveRhoPlatformCampaignRenewalReadOnly.before.redacted.json'),
 out=join(root,'artifacts/research-fast-path/20261009-simplified-path/step5-stable-technical-campaign-read-repair-20261106');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const hydrate=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll('<ACCOUNT_ID>',account));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const save=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path),`durable record exists: ${name}`);
 const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const decode=(value:any)=>value&&typeof value==='object'?value:JSON.parse(decodeURIComponent(value));

const before=hydrate(JSON.parse(readFileSync(source,'utf8'))),after=structuredClone(before),rows=after.Statement
 .filter((row:any)=>row.Sid==='ReadOnlyNewRenewalCampaignAndAdmission');
assert.equal(rows.length,1,'target statement inventory changed');
const target={Sid:'ReadOnlyNewRenewalCampaignAndAdmission',Effect:'Allow',Action:'dynamodb:GetItem',
 Resource:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,Condition:{
  StringEquals:{'aws:RequestedRegion':'us-east-1'},'ForAllValues:StringLike':{'dynamodb:LeadingKeys':[
   'SCIENTIFIC_CAMPAIGN#v2-adaptive-e2e-*','ADMISSION#v2-adaptive-e2e-*',
   'SCIENTIFIC_VALIDATOR_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_OBSERVER_GRANT#v2-adaptive-e2e-*',
   'SCIENTIFIC_LAUNCH_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_UPSTREAM_RUNTIME#v2-adaptive-e2e-*',
  ]},Null:{'dynamodb:LeadingKeys':'false'}}};
after.Statement[after.Statement.indexOf(rows[0])]=target;
const unchanged=structuredClone(before);unchanged.Statement[before.Statement.indexOf(before.Statement.find((row:any)=>row.Sid===target.Sid))]=target;
assert.deepEqual(after,unchanged,'policy changed outside approved statement');
assert(JSON.stringify(after).replace(/\s/g,'').length<=6144,'managed policy exceeds 6144 characters');

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const metadata=cli(['iam','get-policy','--policy-arn',policyArn]).Policy,
 current=decode(cli(['iam','get-policy-version','--policy-arn',policyArn,'--version-id',metadata.DefaultVersionId]).PolicyVersion.Document);
assert.deepEqual(current,before,'managed policy baseline drift');
const versions=cli(['iam','list-policy-versions','--policy-arn',policyArn]).Versions;assert(versions.length>=1&&versions.length<=5);
mkdirSync(out,{recursive:false});save('before.redacted.json',before);save('after.redacted.json',after);
let writes=0,deletedVersionId:string|undefined;
if(versions.length===5){
 const candidates=versions.filter((row:any)=>!row.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate));assert(candidates.length);
 deletedVersionId=String(candidates[0].VersionId);const intentHash=save('delete.intent.json',{operation:'DeletePolicyVersion',policyName,versionId:deletedVersionId,at:new Date().toISOString()});
 cli(['iam','delete-policy-version','--policy-arn',policyArn,'--version-id',deletedVersionId]);writes++;assert.equal(writes,1);
 const remaining=cli(['iam','list-policy-versions','--policy-arn',policyArn]).Versions;assert(!remaining.some((row:any)=>row.VersionId===deletedVersionId));
 save('delete.ack.json',{operation:'DeletePolicyVersion',versionId:deletedVersionId,intentHash,exactReadback:true,at:new Date().toISOString()});
}
const afterHash=sha(Buffer.from(JSON.stringify(redact(after)))),intentHash=save('create.intent.json',{operation:'CreatePolicyVersion',policyName,
 beforeDefaultVersionId:metadata.DefaultVersionId,afterDocumentSha256:afterHash,setAsDefault:true,at:new Date().toISOString()});
const created=cli(['iam','create-policy-version','--policy-arn',policyArn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;
writes++;assert(writes<=2);assert.equal(created.IsDefaultVersion,true);
const readMeta=cli(['iam','get-policy','--policy-arn',policyArn]).Policy,
 readDocument=decode(cli(['iam','get-policy-version','--policy-arn',policyArn,'--version-id',created.VersionId]).PolicyVersion.Document);
assert.equal(readMeta.DefaultVersionId,created.VersionId);assert.deepEqual(readDocument,after,'exact policy readback mismatch');
save('create.ack.json',{operation:'CreatePolicyVersion',versionId:created.VersionId,deletedVersionId,intentHash,afterDocumentSha256:afterHash,exactReadback:true,at:new Date().toISOString()});
const completionHash=save('completion.json',{approvalId:'RESEARCH-FAST-PATH-STABLE-TECHNICAL-CAMPAIGN-READ-REPAIR',policyName,
 versionId:created.VersionId,afterDocumentSha256:afterHash,awsWrites:writes,exactReadback:true,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',policyName,versionId:created.VersionId,afterDocumentSha256:afterHash,completionHash,awsWrites:writes},null,2));
