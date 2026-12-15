/** One-shot publication of seven exact pilot settings and their version-bound
 * launch plan. Intents and ACKs make every operation power-loss recoverable. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {bindResearchFastPathPilotLaunchPlan,prepareResearchFastPathPilotCampaign} from '../lib/research-fast-path-pilot-campaign.js';

assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^\d{12}$/);
const workerIamRecovery=process.env.RESEARCH_FAST_PATH_WORKER_IAM_RECOVERY==='1';
const finalizerIamRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_IAM_RECOVERY==='1';
const finalizerRoleRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ROLE_IAM_RECOVERY==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const validatorIamRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_IAM_RECOVERY==='1';
const validatorBindingRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_BINDING_RECOVERY==='1';
const validatorRuntimeRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_RUNTIME_RECOVERY==='1';
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';assert(proposalAttempt===''||/^[a-z0-9][a-z0-9-]{0,31}$/.test(proposalAttempt));
assert([workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length<=1,'select only one recovery mode');
const region='us-east-1',profile='adaptive-rho-deploy',campaign=validatorRuntimeRecovery?'v2-adaptive-e2e-20261106130000':validatorBindingRecovery?'v2-adaptive-e2e-20261106150000':validatorIamRecovery?'v2-adaptive-e2e-20261106090000':observerRaceRecovery?'v2-adaptive-e2e-20261105160000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105050000':finalizerIamRecovery?'v2-adaptive-e2e-20261105030000':workerIamRecovery?'v2-adaptive-e2e-20261105120000':'v2-adaptive-e2e-20261103130000',base=join(root,'artifacts/research-fast-path/20261009-simplified-path'),
 proposal=join(base,(validatorRuntimeRecovery?'step5-validator-runtime-recovery-proposal-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-proposal-20261106':validatorIamRecovery?'step5-validator-iam-recovery-proposal-20261106':observerRaceRecovery?'step5-observer-race-recovery-proposal-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-proposal-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-recovery-proposal-20261105':workerIamRecovery?'step5-worker-iam-recovery-proposal-attempt3-20261105':'step5-resilient-pilot-recovery-20261103')+(proposalAttempt?`-${proposalAttempt}`:'')),iam=join(base,validatorRuntimeRecovery?'step5-validator-runtime-recovery-execution-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-execution-20261106':validatorIamRecovery?'step5-validator-iam-recovery-execution-20261106':observerRaceRecovery?'step5-observer-race-iam-execution-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-execution-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-recovery-execution-20261105':workerIamRecovery?'step5-worker-iam-recovery-execution-20261105':'step5-resilient-pilot-iam-20261103'),out=join(base,validatorRuntimeRecovery?'step5-validator-runtime-materialization-20261106':validatorBindingRecovery?'step5-validator-binding-materialization-20261106':validatorIamRecovery?'step5-validator-iam-materialization-20261106':observerRaceRecovery?'step5-observer-race-materialization-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-materialization-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-materialization-20261105':workerIamRecovery?'step5-worker-iam-materialization-20261105':'step5-resilient-pilot-materialization-20261103');
mkdirSync(out,{recursive:false});
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex'),redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);const b=Buffer.from(redact(v)),f=openSync(p,'wx',0o600);try{writeSync(f,b);fsyncSync(f);}finally{closeSync(f);}return sha(b);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const expectedPacket=(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:workerIamRecovery?'sha256:fdc820baefb1ad4f83a062e2b337ab879ba3732e2e9ead00e36ab272db7fca4f':'sha256:68a749891b35049501b54f6a2d6450b7b09e65cc47d3f4c1f7700b41a5e2ff1f';
assert.match(expectedPacket??'',/^sha256:[a-f0-9]{64}$/);assert.equal(sha(readFileSync(join(proposal,'packet.json'))),expectedPacket);
const iamCompletion=JSON.parse(readFileSync(join(iam,'completion.json'),'utf8'));
assert.equal(iamCompletion.approvalId,validatorRuntimeRecovery?'RESEARCH-FAST-PATH-VALIDATOR-RUNTIME-REPAIR-AND-E2E-20261106':validatorBindingRecovery?'RESEARCH-FAST-PATH-VALIDATOR-CONFIGURATION-BINDING-REPAIR-AND-E2E-20261106':validatorIamRecovery?'RESEARCH-FAST-PATH-VALIDATOR-IAM-REPAIR-AND-E2E-20261106':observerRaceRecovery?'RESEARCH-FAST-PATH-OBSERVER-CONCURRENT-LEDGER-REPAIR-AND-E2E-20261105':finalizerRoleRecovery?'RESEARCH-FAST-PATH-FINALIZER-ROLE-IAM-REPAIR-AND-E2E-20261105':finalizerIamRecovery?'RESEARCH-FAST-PATH-FINALIZER-COMPANION-IAM-REPAIR-AND-E2E-20261105':workerIamRecovery?'RESEARCH-FAST-PATH-WORKER-IAM-REPAIR-AND-E2E-20261105':'RESEARCH-FAST-PATH-RESILIENT-PILOT-RECOVERY-20261103');
assert.equal(iamCompletion.campaignId,campaign);assert.equal(iamCompletion.exactReadback,true);assert(iamCompletion.awsWrites<=8);
const rows=JSON.parse(readFileSync(join(proposal,'settings-publications.redacted.json'),'utf8'));assert.equal(rows.length,7);
const files=['generation.json','evaluation.json','training.json','selection.json','execution-0.json','execution-1.json','reduction.json'],pilotRoot=join(root,'artifacts/pre-pilot/20260918-pilot-release-bundle-v4');
const settings=files.map(file=>({stage:file.startsWith('execution-')?'execution':file.slice(0,-5),file,body:readFileSync(join(pilotRoot,'settings',file))})) as any;
const scope=JSON.parse(readFileSync(join(pilotRoot,'validator-scope-input.json'),'utf8')),
 plan=JSON.parse(readFileSync(join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2/launch-plan.json'),'utf8')),
 prepared=prepareResearchFastPathPilotCampaign(settings,scope,plan,campaign);
const proposalPacket=JSON.parse(readFileSync(join(proposal,'packet.json'),'utf8'));
assert.equal(prepared.configurationHash,(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?proposalPacket.pilot.configurationHash:workerIamRecovery?'sha256:848fd3a876a7e7f17a9da4e6261c106df52c5c1f1e9d9ac0576dbe376da96c2d':'sha256:486ccad93379bb1b3d733745e53a9b2c20e1b646819e28572007cc605287cca7');
for(const row of rows){const item=prepared.settings.find(x=>x.file===row.file);assert(item);assert.equal(item.key,row.target.key);assert.equal(item.sha256,row.target.sha256);assert.equal(item.bytes,row.target.bytes);assert.deepEqual(Buffer.from(item.body),Buffer.from(row.target.bodyBase64,'base64'));}
async function body(got:any){assert(got.Body);return Buffer.from(await got.Body.transformToByteArray());}
async function main(){
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 for(const stack of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'])assert.equal(cli(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
 assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,[]);assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns,[]);
 for(const prefix of ['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#']){
  const got=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+campaign},sk:{S:prefix.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE'}}),'--consistent-read']);assert.equal(got.Item,undefined,`target identity exists: ${prefix}`);
 }
 save('preflight.redacted.json',{at:new Date().toISOString(),stacks:'UPDATE_COMPLETE',ecsRunning:0,ecsPending:0,targetIdentity:'ABSENT',awsWrites:0});
 const credentials=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile',profile,'--format','process'],{encoding:'utf8',windowsHide:true,timeout:90000,stdio:['ignore','pipe','pipe']}));
 const s3=new S3Client({region,maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:credentials.AccessKeyId,secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken}}),
  bucket=`adaptive-rho-dev-artifacts-${account}-${region}`,receipts:any[]=[];
 try{
  for(const row of rows){const expected=Buffer.from(row.target.bodyBase64,'base64'),operation=`setting-${row.file.replace('.json','')}`,
   intentHash=save(`${operation}.intent.json`,{operation:'PutObject',bucket,key:row.target.key,sha256:row.target.sha256,bytes:expected.length,ifNoneMatch:'*',at:new Date().toISOString()});
   let put:any;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:row.target.key,Body:expected,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(row.target.sha256.slice(7),'hex').toString('base64')}));}
   catch(error){save(`${operation}.unknown.json`,{intentHash,error:String(error),at:new Date().toISOString()});throw error;}
   assert(put.VersionId&&put.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:row.target.key,VersionId:put.VersionId,ExpectedBucketOwner:account})),actual=await body(got);assert.deepEqual(actual,expected);assert.equal(sha(actual),row.target.sha256);
   const receipt={key:row.target.key,version_id:put.VersionId,sha256:row.target.sha256,bytes:expected.length};save(`${operation}.ack.json`,{...receipt,intentHash,requestId:put.$metadata.requestId,exactReadback:true,at:new Date().toISOString()});receipts.push(receipt);
  }
  const bound=bindResearchFastPathPilotLaunchPlan(plan,prepared,receipts),planBytes=Buffer.from(JSON.stringify(bound)),planHash=sha(planBytes),key=`scientific-v2/launch-plans/${campaign}/${planHash.slice(7)}.json`;
  save('launch-plan.redacted.json',bound);const intentHash=save('launch-plan.intent.json',{operation:'PutObject',bucket,key,sha256:planHash,bytes:planBytes.length,ifNoneMatch:'*',at:new Date().toISOString()});
  let put:any;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:planBytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(planHash.slice(7),'hex').toString('base64')}));}
  catch(error){save('launch-plan.unknown.json',{intentHash,error:String(error),at:new Date().toISOString()});throw error;}
  assert(put.VersionId&&put.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account})),actual=await body(got);assert.deepEqual(actual,planBytes);
  const ack={key,versionId:put.VersionId,sha256:planHash,bytes:planBytes.length,intentHash,requestId:put.$metadata.requestId,exactReadback:true,at:new Date().toISOString()};save('launch-plan.ack.json',ack);
  const completionHash=save('completion.json',{campaign,configurationHash:prepared.configurationHash,scopeHash:prepared.scopeHash,settings:receipts,launchPlan:ack,awsWrites:8,at:new Date().toISOString()});
  console.log(JSON.stringify({status:'PASS',campaign,configurationHash:prepared.configurationHash,completionHash,awsWrites:8},null,2));
 }finally{s3.destroy();}
}
main().catch((error:any)=>{console.error(redact({status:'STOPPED',error:error?.message??String(error)}));process.exitCode=1;});
