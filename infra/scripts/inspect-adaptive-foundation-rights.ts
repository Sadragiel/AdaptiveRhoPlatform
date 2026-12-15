/** ADAPTIVE-FOUNDATION: read-only rights inventory. Never mutates or assumes a
 * different principal. Stop on the first failed AWS operation, including reads.
 * Account identifiers are kept in memory and redacted in saved evidence. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const directory=resolve(__dirname,'../../artifacts/step14b/adaptive-foundation-rights-'+randomUUID());
mkdirSync(directory);let operation='local',calls=0;
const allowed=new Set(['sts:get-caller-identity','iam:get-role','iam:list-role-policies',
 'iam:get-role-policy','iam:list-attached-role-policies','iam:get-policy','iam:get-policy-version',
 'ecr:get-repository-policy','ecr:describe-repositories']);
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name+'.json'),scrub(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');assert(allowed.has(operation));assert(++calls<=140);
 const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1',
  '--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,
  stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(raw);}
try{
 assert.equal(process.argv.length,2);console.log(JSON.stringify({directory,readOnly:true}));
 const id=read(['sts','get-caller-identity']);assert.match(id.Account,/^\d{12}$/);
 assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);save('identity',id);
 for(const [label,role]of [['deployment','AdaptiveRhoPlatformDeploymentRole'],
  ['cloudformation',`cdk-hnb659fds-cfn-exec-role-${id.Account}-us-east-1`]]){
  const metadata=read(['iam','get-role','--role-name',role]);save(label+'-role',metadata);
  const inline=read(['iam','list-role-policies','--role-name',role]);save(label+'-inline-names',inline);
  const attached=read(['iam','list-attached-role-policies','--role-name',role]);save(label+'-attachments',attached);
  const documents:any[]=[];
  for(const name of inline.PolicyNames){const doc=read(['iam','get-role-policy','--role-name',role,'--policy-name',name]);
   documents.push(doc);save(label+'-inline-'+name,doc);}
  for(const p of attached.AttachedPolicies){
   const meta=read(['iam','get-policy','--policy-arn',p.PolicyArn]);save(label+'-managed-'+p.PolicyName+'-metadata',meta);
   const version=read(['iam','get-policy-version','--policy-arn',p.PolicyArn,'--version-id',meta.Policy.DefaultVersionId]);
   documents.push({name:p.PolicyName,metadata:meta,version});save(label+'-managed-'+p.PolicyName,version);
  }
  save(label+'-complete',{role,documents,complete:true});
  console.log(JSON.stringify({role:label,inline:inline.PolicyNames.length,managed:attached.AttachedPolicies.length,complete:true}));
 }
 save('repository',read(['ecr','describe-repositories','--repository-names','adaptive-rho-dev-workers']));
 save('repository-policy',read(['ecr','get-repository-policy','--repository-name','adaptive-rho-dev-workers']));
 save('complete',{at:new Date().toISOString(),calls,awsWrites:0,readOnly:true});
 console.log(JSON.stringify({directory,calls,complete:true,awsWrites:0}));
}catch(e:any){const failure={operation,calls,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};
 save('STOPPED',failure);console.error(scrub({directory,...failure}));process.exitCode=1;}
