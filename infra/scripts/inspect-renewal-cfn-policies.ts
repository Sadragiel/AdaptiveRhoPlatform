/** Read-only inventory of the existing CloudFormation execution role.
 * No policy changes, simulation fallback, AssumeRole or deployment. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const [account,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert.match(account??'',/^\d{12}$/);
const dir=resolve(__dirname,'../../artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56'),run=randomUUID();
const role=`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`,evidence:any={at:new Date().toISOString(),role,managed:[],inline:[],awsWrites:0};
let operation='local';const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
function save(name:string,v:any){const fd=openSync(join(dir,name),'wx',0o600);try{writeSync(fd,scrub(v));fsyncSync(fd);}finally{closeSync(fd);}}
function read(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 const id=read(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 evidence.metadata=read(['iam','get-role','--role-name',role]).Role;
 const attached=read(['iam','list-attached-role-policies','--role-name',role]).AttachedPolicies;
 for(const p of attached){const metadata=read(['iam','get-policy','--policy-arn',p.PolicyArn]).Policy;
  const version=read(['iam','get-policy-version','--policy-arn',p.PolicyArn,'--version-id',metadata.DefaultVersionId]).PolicyVersion;
  evidence.managed.push({name:p.PolicyName,arn:p.PolicyArn,metadata,version});
 }
 for(const name of read(['iam','list-role-policies','--role-name',role]).PolicyNames)evidence.inline.push(read(['iam','get-role-policy','--role-name',role,'--policy-name',name]));
 save('cfn-policy-inventory-'+run+'.json',{...evidence,complete:true});
 const selected=[];
 for(const p of [...evidence.managed.map((m:any)=>({name:m.name,doc:m.version.Document})),...evidence.inline.map((m:any)=>({name:m.PolicyName,doc:m.PolicyDocument}))]){
  for(const statement of p.doc.Statement){const actions=[statement.Action??[]].flat();
   if(actions.some((a:string)=>a==='*'||/^s3:|^iam:.*Policy|^lambda:|^states:/.test(a)))selected.push({policy:p.name,statement});
  }
 }
 console.log(scrub({inventory:'cfn-policy-inventory-'+run+'.json',managed:evidence.managed.length,inline:evidence.inline.length,boundary:evidence.metadata.PermissionsBoundary??null,selected}));
}catch(e:any){save('STOPPED-cfn-policy-'+run+'.json',{...evidence,operation,error:e?.stderr?.toString()||e.message,stopped:true});console.error(scrub({operation,error:e?.stderr?.toString()||e.message,stopped:true}));process.exitCode=1;}
