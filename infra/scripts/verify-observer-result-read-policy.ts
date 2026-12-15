/** Use only after the user confirms the manual result-read policy update.
 * Read-only exact policy readback and simulations; no run/deploy/IAM writes. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {assertScientificResultReadSimulationV2} from '../lib/scientific-operator-result-access-v2.js';
const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/operator');
const expected=JSON.parse(readFileSync(join(root,'docs/aws/step14b-observer-repaired-result-read-policy.proposed.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
let operation='local';const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function cli(a:string[]){operation=a.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:8e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const arn=`arn:aws:iam::${account}:policy/AdaptiveRhoPlatformCampaignRenewalReadOnly`;
 const attached=cli(['iam','list-attached-role-policies','--role-name','AdaptiveRhoPlatformDeploymentRole']);assert(attached.AttachedPolicies.some((p:any)=>p.PolicyArn===arn));
 const metadata=cli(['iam','get-policy','--policy-arn',arn]);const version=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.Policy.DefaultVersionId]);assert.deepEqual(version.PolicyVersion.Document,expected,'active read policy differs from proposal');
 const resources=expected.Statement.at(-1).Resource.map((r:string)=>r.endsWith('objects/*')?r.slice(0,-1)+'0'.repeat(64):r);
 const simulation=cli(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names','s3:GetObjectVersion','--resource-arns',...resources,'--context-entries',JSON.stringify([{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'}])]);
 writeFileSync(join(dir,'result-read-policy-inspection-'+randomUUID()+'.json'),scrub({at:new Date().toISOString(),metadata,version,simulation,attached,readOnly:true,awsWrites:0}),{flag:'wx'});
 assertScientificResultReadSimulationV2(simulation,resources);
 writeFileSync(join(dir,'result-read-policy-verified-'+randomUUID()+'.json'),scrub({at:new Date().toISOString(),metadata,version,simulation,attached,readOnly:true,awsWrites:0}),{flag:'wx'});
 console.log('Result-read policy exact readback PASS; 12/12 manifest/object-version scope simulations allowed; no AWS writes.');
}catch(e:any){const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};writeFileSync(join(dir,'STOPPED-result-read-policy-'+randomUUID()+'.json'),scrub(failure),{flag:'wx'});console.error(scrub(failure));process.exitCode=1;}
