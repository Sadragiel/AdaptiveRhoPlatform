/** Read-only grammar check of two PROPOSED identity policy documents. Never
 * creates/updates a policy. Runtime account materialization stays in memory. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const root=resolve(__dirname,'../..'),source=join(root,'artifacts/step14b/adaptive-foundation-rights-7e14041a-1732-4361-83c1-fda807e6d270');
const directory=join(root,'artifacts/step14b/adaptive-foundation-policy-validation-'+randomUUID());mkdirSync(directory);let operation='local';
const save=(name:string,value:unknown)=>writeFileSync(join(directory,name+'.json'),JSON.stringify(value,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');assert(['sts:get-caller-identity','accessanalyzer:validate-policy'].includes(operation));
 return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:4e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{assert.equal(process.argv.length,2);const id=read(['sts','get-caller-identity']);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const load=(file:string)=>JSON.parse(readFileSync(file,'utf8').replaceAll('<ACCOUNT_ID>',id.Account).replaceAll('ACCOUNT_ID',id.Account));
 const cfn=load(join(root,'docs/aws/step14b-adaptive-foundation-cfn-additions.json'));
 const inspection=load(join(source,'deployment-managed-AdaptiveRhoPlatformAdaptiveBaselineReadOnly.json')).PolicyVersion.Document;
 inspection.Statement.push(...load(join(root,'docs/aws/step14b-adaptive-foundation-inspection-additions.json')));
 const summaries=[];for(const [label,policy]of [['cfn',cfn],['inspection',inspection]]as const){
  assert(JSON.stringify(policy).length<6144);const result=read(['accessanalyzer','validate-policy','--policy-type','IDENTITY_POLICY','--policy-document',JSON.stringify(policy)]);
  assert(!result.nextToken);save(label,{result,compactCharacters:JSON.stringify(policy).length});
  assert.equal(result.findings.filter((f:any)=>['ERROR','SECURITY_WARNING'].includes(f.findingType)).length,0);
  summaries.push({label,findings:result.findings.length});}
 save('complete',{at:new Date().toISOString(),summaries,awsWrites:0});console.log(JSON.stringify({directory,summaries,awsWrites:0}));
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,awsWrites:0};save('STOPPED',failure);console.error(JSON.stringify(failure).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'));process.exitCode=1;}
