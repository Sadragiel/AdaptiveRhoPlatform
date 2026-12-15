/** READ ONLY. Produces the exact policy-document hash needed by a later user
 * approval manifest. It neither simulates authority nor changes IAM. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {join,resolve,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {createAdaptiveReleaseAwsSession} from './support/adaptive-release-aws-session.js';
import {readAdaptiveReleasePermissions} from './support/adaptive-release-permission-readback.js';
async function main(){assert.equal(process.argv.length,2);
const raw=execFileSync('aws',['sts','get-caller-identity','--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}),identity=JSON.parse(raw),account=identity.Account;
assert.match(account,/^\d{12}$/);assert.match(identity.Arn,new RegExp(`^arn:aws:sts::${account}:assumed-role/AdaptiveRhoPlatformDeploymentRole/`));
const call=createAdaptiveReleaseAwsSession({account,allowMutations:false,maximumCalls:100}),result=await readAdaptiveReleasePermissions(account,call),
 root=resolve(__dirname,'../..'),directory=join(root,'artifacts/step14b','adaptive-release-permissions-'+randomUUID());mkdirSync(directory);
const value={schemaVersion:'14B.adaptive-release-permission-evidence.1',observedAt:new Date().toISOString(),region:'us-east-1',identityArn:identity.Arn.replace(account,'<ACCOUNT_ID>'),
 permissionReadbackHash:result.hash,readback:result.readback,readOnly:true,deploymentAuthorized:false,fundingAuthorized:false,workloadLaunchAuthorized:false},bytes=JSON.stringify(value,null,2)+'\n';
assert(!bytes.includes(account));const fd=openSync(join(directory,'evidence.json'),'wx',0o600);try{writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({directory:relative(root,directory).replaceAll('\\','/'),permissionReadbackHash:result.hash,readOnly:true}));
}
main().catch(error=>{console.error(String(error?.message??error).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'));process.exitCode=1;});
