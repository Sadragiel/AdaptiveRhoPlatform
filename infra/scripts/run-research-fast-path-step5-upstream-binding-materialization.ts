/** Publish seven approved settings and their bound launch plan exactly once. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {bindRenewedLaunchPlanV2,prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^\d{12}$/);
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const campaign=recoveryV6?'v2-adaptive-e2e-20261012002000':'v2-adaptive-e2e-20261011221453',base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),proposal=join(base,recoveryV6?'step5-log-options-recovery-proposal-v6-attempt2-20261012':'step5-upstream-binding-recovery-proposal-v5-20261011'),out=join(base,recoveryV6?'step5-log-options-materialization-20261012':'step5-upstream-binding-materialization-20261011');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const packet=load(join(proposal,'packet.json'));assert.equal(sha(readFileSync(join(proposal,'packet.json'))),recoveryV6?'sha256:dd7c707ab8b6f75deb40d44049de505837819298cbb303f87839e8be6e0e5ed1':'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd');
const rows=load(join(proposal,'settings-publications.redacted.json'));assert.equal(rows.length,7);
const originalRoot=join(root,'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03'),originalScope=readFileSync(join(originalRoot,'package/validator-scope.json')),
 originalPlan=load(join(root,'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json')),
 originalSettings=['generation','evaluation','training','selection','execution-0','execution-1','reduction'].map(file=>({stage:file.startsWith('execution-')?'execution':file,file:file+'.json',body:readFileSync(join(originalRoot,'settings',file+'.json'))})),
 priorPlan=load(join(base,'step4-launch-plan-20261010/launch-plan.redacted.json')),
 priorRows=load(join(base,'step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f/settings-publications.redacted.json')),
 priorSettings=priorRows.map((r:any)=>({stage:r.stage,file:r.file,body:Buffer.from(r.targetBodyBase64,'base64')})),
 sourcePlan=load(join(base,'step5-campaign-materialization-20261011/launch-plan.redacted.json')),
 sourceRows=load(join(base,'step5-runtime-iam-repair-proposal-v2-20261011/settings-publications.redacted.json')),
 sourceSettings=sourceRows.map((r:any)=>({stage:r.stage,file:r.file,body:Buffer.from(r.target.bodyBase64,'base64')}));
const renewalSourcePlan=recoveryV6?load(join(base,'step5-upstream-binding-materialization-20261011/launch-plan.redacted.json')):sourcePlan,
 renewalSourceSettings=recoveryV6?load(join(base,'step5-upstream-binding-recovery-proposal-v5-20261011/settings-publications.redacted.json')).map((r:any)=>({stage:r.stage,file:r.file,body:Buffer.from(r.target.bodyBase64,'base64')})):sourceSettings,
 prior=prepareNamedScientificCampaignRenewalV2(originalScope,sha(originalScope),originalPlan,originalSettings as any,'v2-adaptive-e2e-20261009125600'),current=prepareNamedScientificCampaignRenewalV2(prior.scopeBytes,prior.scopeHash,priorPlan,priorSettings,'v2-adaptive-e2e-20261011185603'),source=prepareNamedScientificCampaignRenewalV2(current.scopeBytes,current.scopeHash,sourcePlan,sourceSettings,'v2-adaptive-e2e-20261011221453'),next=recoveryV6?prepareNamedScientificCampaignRenewalV2(source.scopeBytes,source.scopeHash,renewalSourcePlan,renewalSourceSettings,campaign):source;
assert.equal(next.scopeHash,packet.settings.newScopeHash);for(let i=0;i<rows.length;i++){const expected=Buffer.from(rows[i].target.bodyBase64,'base64');assert.deepEqual(expected,Buffer.from(next.settings[i].body));assert.equal(next.settings[i].key,rows[i].target.key);}
const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],{encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:15000}}),bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`;
mkdirSync(out,{recursive:true});const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p));const b=Buffer.from(JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n');writeFileSync(p,b,{flag:'wx'});return sha(b);};
async function bytes(x:any){assert(x.Body);return Buffer.from(await x.Body.transformToByteArray());}
async function put(name:string,key:string,body:Buffer){const digest=sha(body),intentHash=save(`${name}.intent.json`,{operation:'PutObject',bucket,key,sha256:digest,bytes:body.length,ifNoneMatch:'*',at:new Date().toISOString()});let reply:any;try{reply=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:body,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(digest.slice(7),'hex').toString('base64')}));}catch(error){save(`${name}.unknown.json`,{intentHash,error:String(error),at:new Date().toISOString()});throw error;}assert(reply.VersionId&&reply.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:reply.VersionId,ExpectedBucketOwner:account})),actual=await bytes(got);assert.deepEqual(actual,body);assert.equal(sha(actual),digest);const receipt={key,versionId:reply.VersionId,version_id:reply.VersionId,sha256:digest,bytes:body.length};save(`${name}.ack.json`,{...receipt,intentHash,requestId:reply.$metadata.requestId??'UNKNOWN',exactReadback:true,at:new Date().toISOString()});return receipt;}
async function main(){try{const receipts=[];for(let i=0;i<rows.length;i++){const body=Buffer.from(rows[i].target.bodyBase64,'base64'),name=`setting-${rows[i].file.replace('.json','')}`,ackPath=join(out,`${name}.ack.json`);assert.equal(sha(body),rows[i].target.sha256);
  if(existsSync(ackPath)){const ack=load(ackPath);assert.equal(ack.key,rows[i].target.key);assert.equal(ack.sha256,rows[i].target.sha256);assert.equal(ack.bytes,body.length);assert(ack.exactReadback);receipts.push({key:ack.key,version_id:ack.version_id,sha256:ack.sha256,bytes:ack.bytes});}
  else {const receipt=await put(name,rows[i].target.key,body);receipts.push({key:receipt.key,version_id:receipt.version_id,sha256:receipt.sha256,bytes:receipt.bytes});}}
 const plan=bindRenewedLaunchPlanV2(renewalSourcePlan,next,receipts),planBytes=Buffer.from(JSON.stringify(plan)),planHash=sha(planBytes),key=`scientific-v2/launch-plans/${campaign}/${planHash.slice(7)}.json`;save('launch-plan.redacted.json',plan);const launchPlan=await put('launch-plan',key,planBytes);const completionHash=save('completion.json',{campaign,settings:receipts,launchPlan,awsWrites:8,at:new Date().toISOString()});console.log(JSON.stringify({status:'PASS',completionHash,launchPlan,awsWrites:8},null,2));}finally{s3.destroy();}}
main().catch(e=>{console.error(e);process.exitCode=1;});
