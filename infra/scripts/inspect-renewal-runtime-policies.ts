/** Read-only drift gate before the approved campaign scope rebinding. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const [account,...rest]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(rest.length,0);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const read=(p:string)=>JSON.parse(readFileSync(join(root,p),'utf8').replaceAll('<ACCOUNT_ID>',account));
const t=read('artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157/ExecutionPlane.redacted.json');
const run=randomUUID(),evidence:any={at:new Date().toISOString(),readOnly:true,roles:[],managed:[]};let operation='local';
function save(name:string,v:unknown){const f=openSync(join(dir,name),'wx',0o600);try{writeSync(f,JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'));fsyncSync(f);}finally{closeSync(f);}}
function cli(args:string[]){operation=args.slice(0,2).join(':');const s=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(s);}
try{
 const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 for(const k of ['Generation','Evaluation','Training','Selection','Execution','Reduction','Validator','Finalizer','FinalizerCompanion','Observer','Dispatcher','ObserverWorkflow','LaunchWorkflow']){
  const id='ScientificV2'+k+'Role',p=t.Resources[id].Properties;assert.equal(typeof p.RoleName,'string');
  const policies=[];
  for(const expected of p.Policies){const actual=cli(['iam','get-role-policy','--role-name',p.RoleName,'--policy-name',expected.PolicyName]);assert.deepEqual(actual.PolicyDocument,expected.PolicyDocument,'active runtime policy drift: '+id);policies.push(actual);}
  evidence.roles.push({id,roleName:p.RoleName,policies});save(`runtime-policies-${run}-${evidence.roles.length}.json`,evidence);console.log(id+' PASS');
 }
 for(const id of ['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB']){
  const p=t.Resources[id].Properties,arn=`arn:aws:iam::${account}:policy/${p.ManagedPolicyName}`;
  const metadata=cli(['iam','get-policy','--policy-arn',arn]),version=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.Policy.DefaultVersionId]);
  assert.deepEqual(version.PolicyVersion.Document,p.PolicyDocument,'active controller policy drift');evidence.managed.push({id,metadata,version});console.log(id+' PASS');
 }
 save(`runtime-policies-complete-${run}.json`,{...evidence,complete:true,completedAt:new Date().toISOString()});
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true};save(`STOPPED-runtime-policies-${run}.json`,{...evidence,...failure});console.error(JSON.stringify(failure).replaceAll(account,'<ACCOUNT_ID>'));process.exitCode=1;}
