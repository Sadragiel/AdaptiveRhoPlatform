/** Read-only reconciliation of one interrupted approved S3 upload. No PUT. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/adaptive-upstream-publication-20260917');
const intent=JSON.parse(readFileSync(join(dir,'generation-intent.json'),'utf8'));let operation='local';
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>');
function read(args:string[]){operation=args.slice(0,2).join(':');assert(['sts:get-caller-identity','s3api:list-objects-v2'].includes(operation));
 return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:4e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 assert.equal(process.argv.length,2);assert.equal(intent.key,'jobs/v2/generation/v2-adaptive-acceptance-20260917/41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e/settings/54d9bb052d619277620b18643e0f29008e480a98af234e9996a34e067c26a19f');
 const id=read(['sts','get-caller-identity']);assert.match(id.Account,/^\d{12}$/);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const response=read(['s3api','list-objects-v2','--bucket',`adaptive-rho-dev-artifacts-${id.Account}-us-east-1`,'--prefix',intent.key,'--max-keys','10','--expected-bucket-owner',id.Account]);assert(!response.IsTruncated);
 const result={at:new Date().toISOString(),intent,readOnly:true,response,currentObjectPresent:(response.Contents??[]).some((o:any)=>o.Key===intent.key),awsWrites:0};
 const file=join(dir,'generation-reconcile-'+randomUUID()+'.json');writeFileSync(file,scrub(result),{flag:'wx'});console.log(scrub({file,...result}));
}catch(e:any){console.error(scrub({operation,error:e.stderr?.toString()||e.message,stopped:true}));process.exitCode=1;}
