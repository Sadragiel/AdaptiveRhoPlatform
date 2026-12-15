/** Read-only current policy inventory; sequential, fail on first API error. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const directory=resolve(__dirname,'../../artifacts/step14b/operator-policies-'+randomUUID());mkdirSync(directory);let operation='local';
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');const output=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:8e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(output);}
try{
 console.log(JSON.stringify({directory,readOnly:true}));const identity=read(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const role='AdaptiveRhoPlatformDeploymentRole',metadata=read(['iam','get-role','--role-name',role]);save('role.json',metadata);
 const inline=read(['iam','list-role-policies','--role-name',role]),attached=read(['iam','list-attached-role-policies','--role-name',role]);save('attachments.json',{inline,attached});const documents:any[]=[];
 for(const name of inline.PolicyNames){const value=read(['iam','get-role-policy','--role-name',role,'--policy-name',name]);save('inline-'+name+'.json',value);documents.push({name,kind:'inline',document:value.PolicyDocument});console.log(JSON.stringify({read:name}));}
 for(const p of attached.AttachedPolicies){assert(p.PolicyArn.startsWith(`arn:aws:iam::${account}:policy/AdaptiveRho`),'out-of-scope policy: request exact read separately');const meta=read(['iam','get-policy','--policy-arn',p.PolicyArn]),version=read(['iam','get-policy-version','--policy-arn',p.PolicyArn,'--version-id',meta.Policy.DefaultVersionId]);save('managed-'+p.PolicyName+'.json',{meta,version});documents.push({name:p.PolicyName,kind:'managed',version:meta.Policy.DefaultVersionId,document:version.PolicyVersion.Document});console.log(JSON.stringify({read:p.PolicyName}));}
 save('complete.json',{completedAt:new Date().toISOString(),documents,boundary:metadata.Role.PermissionsBoundary??null,readOnly:true});console.log(JSON.stringify({complete:true,documents:documents.length}));
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
