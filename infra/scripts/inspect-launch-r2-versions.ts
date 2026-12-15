/** R2 read-only version inventory. First error stops; no alternate identity. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const directory=resolve(__dirname,'../../artifacts/step14b/launch-r2-versions-'+randomUUID());
mkdirSync(directory);let operation='local';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(text);}
try{
 console.log(JSON.stringify({directory,readOnly:true}));
 const identity=read(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 for(const [kind,expected]of [['controller',['1']],['dispatcher',['1','2']]] as const){
  const result=read(['lambda','list-versions-by-function','--function-name','adaptive-rho-dev-scientific-'+kind,'--query','Versions[].{Version:Version,FunctionArn:FunctionArn,CodeSha256:CodeSha256}']);
  save(kind+'.json',result);assert.deepEqual(result.map((v:any)=>v.Version).filter((v:string)=>v!=='$LATEST').sort(),[...expected]);
  console.log(JSON.stringify({kind,versions:result.map((v:any)=>v.Version)}));
 }
 const workflow=read(['stepfunctions','list-state-machine-versions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch`]);
 save('launch.json',workflow);assert.deepEqual(workflow.stateMachineVersions.map((v:any)=>v.stateMachineVersionArn.split(':').at(-1)).sort(),['1']);
 save('complete.json',{readOnly:true,completedAt:new Date().toISOString(),expectedSuccessors:{controller:2,dispatcher:3,launch:2}});
 console.log(JSON.stringify({complete:true}));
}catch(e:any){const failure={operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED.json',failure);console.error(scrub(failure));process.exitCode=1;}
