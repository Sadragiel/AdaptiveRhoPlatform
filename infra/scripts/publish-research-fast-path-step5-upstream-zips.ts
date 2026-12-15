/** Publish exactly the three approved immutable upstream ZIPs, once. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^\d{12}$/);
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),proposal=join(base,observerRaceRecovery?`step5-observer-race-recovery-proposal-20261105${proposalAttempt?`-${proposalAttempt}`:''}`:recoveryV6?'step5-log-options-recovery-proposal-v6-attempt2-20261012':'step5-upstream-binding-recovery-proposal-v5-20261011'),out=join(base,observerRaceRecovery?'step5-observer-race-zip-publication-20261105':recoveryV6?'step5-log-options-zip-publication-20261012':'step5-upstream-zip-publication-file-role-20261011');
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const packet=JSON.parse(readFileSync(join(proposal,'packet.json'),'utf8'));assert.equal(sha(readFileSync(join(proposal,'packet.json'))),observerRaceRecovery?'sha256:a6981b87ca3b5be57d4f9039c5593d800b9ae7b893df28ef206e27bb4897caf3':recoveryV6?'sha256:dd7c707ab8b6f75deb40d44049de505837819298cbb303f87839e8be6e0e5ed1':'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd');
const amendment=(recoveryV6||observerRaceRecovery)?packet:JSON.parse(readFileSync(join(proposal,'fast-safe-amendment.json'),'utf8'));if(!recoveryV6&&!observerRaceRecovery)assert.equal(sha(readFileSync(join(proposal,'fast-safe-amendment.json'))),'sha256:882631df94c71b13fab07c15b9b2315054340b0da53254c35a53ec6e0b772ce5');assert.equal((recoveryV6||observerRaceRecovery)?packet.targetCampaign??packet.campaignId:amendment.campaignId,packet.targetCampaign??packet.campaignId);
const assumed=JSON.parse(execFileSync('aws',['sts','assume-role','--role-arn',`arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-us-east-1`,'--role-session-name','step5-upstream-zips','--duration-seconds','900','--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}})).Credentials;
assert(assumed.AccessKeyId&&assumed.SecretAccessKey&&assumed.SessionToken);
const s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:assumed.AccessKeyId,secretAccessKey:assumed.SecretAccessKey,sessionToken:assumed.SessionToken},requestHandler:{connectionTimeout:3000,requestTimeout:15000}});
const bucket=`cdk-hnb659fds-assets-${account}-us-east-1`;mkdirSync(out,{recursive:false});
const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p));const b=Buffer.from(JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n');writeFileSync(p,b,{flag:'wx'});return sha(b);};
async function body(x:any){assert(x.Body);return Buffer.from(await x.Body.transformToByteArray());}
async function main(){const receipts:any={};try{for(const kind of ['controller','observer','dispatcher'] as const){const item=amendment.packages[kind],manifest=JSON.parse(readFileSync(join(root,item.directory,'manifest.json'),'utf8')),build=manifest.builds[0],bytes=readFileSync(join(root,item.directory,build.zip));
 assert.equal(sha(bytes),item.sha256);assert.equal(manifest.key,`scientific-v2/${kind==='dispatcher'?'launching-dispatcher':kind}/${item.sha256.slice(7)}.zip`);
 const intentHash=save(`${kind}.intent.json`,{operation:'PutObject',bucket,key:manifest.key,sha256:item.sha256,bytes:bytes.length,ifNoneMatch:'*',at:new Date().toISOString()});
 let put:any;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:manifest.key,Body:bytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ChecksumSHA256:Buffer.from(item.sha256.slice(7),'hex').toString('base64')}));}catch(error){save(`${kind}.unknown.json`,{intentHash,error:String(error),at:new Date().toISOString()});throw error;}
 assert(put.VersionId&&put.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:manifest.key,VersionId:put.VersionId,ExpectedBucketOwner:account})),actual=await body(got);assert.deepEqual(actual,bytes);assert.equal(sha(actual),item.sha256);
 receipts[kind]={bucket,key:manifest.key,versionId:put.VersionId,sha256Base64:Buffer.from(item.sha256.slice(7),'hex').toString('base64'),sha256:item.sha256,bytes:bytes.length};save(`${kind}.ack.json`,{...receipts[kind],intentHash,requestId:put.$metadata.requestId??'UNKNOWN',exactReadback:true,at:new Date().toISOString()});}
 const completionHash=save('completion.json',{campaignId:packet.targetCampaign??packet.campaignId,receipts,awsWrites:3,at:new Date().toISOString()});console.log(JSON.stringify({status:'PASS',completionHash,receipts,awsWrites:3},null,2));}finally{s3.destroy();}}
main().catch(e=>{console.error(e);process.exitCode=1;});
