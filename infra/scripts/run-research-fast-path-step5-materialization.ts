/** One-shot Step 5 materialization: seven exact settings and one bound plan. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GetObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {bindRenewedLaunchPlanV2,prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const region='us-east-1',profile='adaptive-rho-deploy',campaign='v2-adaptive-e2e-20261011185603';
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(base,'step5-runtime-iam-repair-proposal-v2-20261011');
const amendment=join(base,'step5-validator-image-amendment-20261011');
const out=join(base,'step5-campaign-materialization-20261011');mkdirSync(out,{recursive:true});
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const save=(name:string,v:unknown)=>{const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);
 const b=Buffer.from(redact(v));const f=openSync(p,'wx',0o600);try{writeSync(f,b);fsyncSync(f);}finally{closeSync(f);}return sha(b);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
assert.equal(sha(readFileSync(join(proposal,'packet.json'))),'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be');
assert.equal(sha(readFileSync(join(amendment,'packet.json'))),'sha256:2a0947a9dcac2fcaed775bd5b3a6478e3d14300b3557b28788ff371b5b67c3b5');
assert.equal(sha(readFileSync(join(amendment,'publication.ack.json'))),'sha256:297bc35179d9d9eb5932a37eb030bd8b290c29f8741294e30814367959e1eb6d');
const rows=JSON.parse(readFileSync(join(proposal,'settings-publications.redacted.json'),'utf8'));
assert.equal(rows.length,7);assert.equal(new Set(rows.map((r:any)=>r.target.key)).size,7);
const sourcePlan=JSON.parse(readFileSync(join(base,'step4-launch-plan-20261010/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const sourcePackage=join(root,'artifacts/step14b/adaptive-upstream-validator-f856bf137a4842c5b8584c20102fa2a0');
const sourceScope=readFileSync(join(sourcePackage,'package/validator-scope.json'));
const sourceSettings=rows.map((r:any)=>({stage:r.stage,file:r.file,body:readFileSync(join(sourcePackage,'settings',r.file))}));
for(let i=0;i<rows.length;i++){
 assert.equal(sourceSettings[i].body.length,rows[i].source.bytes);
 assert.equal(sha(sourceSettings[i].body),rows[i].source.sha256);
}
const prepared=prepareNamedScientificCampaignRenewalV2(sourceScope,sha(sourceScope),sourcePlan,sourceSettings,campaign);
assert.equal(prepared.scopeHash,'sha256:fbf0a197ee3c4b8c86d17957c04b3ff5400ac0ba5bed1067fce8f9ed578f41d9');
assert.deepEqual(Buffer.from(prepared.scopeBytes),readFileSync(join(amendment,'package/validator-scope.json')));

async function body(got:any){assert(got.Body);return Buffer.from(await got.Body.transformToByteArray());}
async function main(){
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const credentials=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile',profile,'--format','process'],
  {encoding:'utf8',windowsHide:true,timeout:90000,stdio:['ignore','pipe','pipe']}));
 const s3=new S3Client({region,maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:15000},
  credentials:{accessKeyId:credentials.AccessKeyId,secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken}});
 const bucket=`adaptive-rho-dev-artifacts-${account}-${region}`,receipts:any[]=[];
 try{
  for(let i=0;i<rows.length;i++){
   const row=rows[i],source=await s3.send(new GetObjectCommand({Bucket:bucket,Key:row.source.key,VersionId:row.source.version_id,ExpectedBucketOwner:account}));
   const sourceBytes=await body(source);assert.equal(source.VersionId,row.source.version_id);assert.equal(sourceBytes.length,row.source.bytes);assert.equal(sha(sourceBytes),row.source.sha256);
   const expected=Buffer.from(row.target.bodyBase64,'base64');assert.equal(expected.length,row.target.bytes);assert.equal(sha(expected),row.target.sha256);
   assert.deepEqual(expected,Buffer.from(prepared.settings[i].body));assert.equal(prepared.settings[i].key,row.target.key);
   const operation=`setting-${row.file.replace('.json','')}`;const intent=save(`${operation}.intent.json`,{kind:'PutObject',bucket,key:row.target.key,sha256:row.target.sha256,bytes:expected.length,ifNoneMatch:'*',at:new Date().toISOString()});
   let put:any;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:row.target.key,Body:expected,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(row.target.sha256.slice(7),'hex').toString('base64')}));}
   catch(error){save(`${operation}.unknown.json`,{intent,error:String(error),at:new Date().toISOString()});throw error;}
   assert(put.VersionId&&put.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:row.target.key,VersionId:put.VersionId,ExpectedBucketOwner:account}));const actual=await body(got);
   assert.equal(got.VersionId,put.VersionId);assert.deepEqual(actual,expected);assert.equal(sha(actual),row.target.sha256);
   const receipt={key:row.target.key,version_id:put.VersionId,sha256:row.target.sha256,bytes:expected.length};
   save(`${operation}.ack.json`,{...receipt,intentHash:intent,requestId:put.$metadata.requestId??'UNKNOWN',exactReadback:true,at:new Date().toISOString()});receipts.push(receipt);
  }
  const plan=bindRenewedLaunchPlanV2(sourcePlan,prepared,receipts);const planBytes=Buffer.from(JSON.stringify(plan)),planHash=sha(planBytes);
  const key=`scientific-v2/launch-plans/${campaign}/${planHash.slice(7)}.json`;
  save('launch-plan.redacted.json',plan);const intent=save('launch-plan.intent.json',{kind:'PutObject',bucket,key,sha256:planHash,bytes:planBytes.length,ifNoneMatch:'*',at:new Date().toISOString()});
  let put:any;try{put=await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:planBytes,IfNoneMatch:'*',ExpectedBucketOwner:account,ContentType:'application/json',ChecksumSHA256:Buffer.from(planHash.slice(7),'hex').toString('base64')}));}
  catch(error){save('launch-plan.unknown.json',{intent,error:String(error),at:new Date().toISOString()});throw error;}
  assert(put.VersionId&&put.VersionId!=='null');const got=await s3.send(new GetObjectCommand({Bucket:bucket,Key:key,VersionId:put.VersionId,ExpectedBucketOwner:account}));const actual=await body(got);
  assert.deepEqual(actual,planBytes);assert.equal(sha(actual),planHash);
  const ack={key,versionId:put.VersionId,sha256:planHash,bytes:planBytes.length,intentHash:intent,requestId:put.$metadata.requestId??'UNKNOWN',exactReadback:true,at:new Date().toISOString()};
  const ackHash=save('launch-plan.ack.json',ack);save('completion.json',{campaign,settings:receipts,launchPlan:ack,validatorImageAck:'sha256:297bc35179d9d9eb5932a37eb030bd8b290c29f8741294e30814367959e1eb6d',awsWrites:8,at:new Date().toISOString()});
  console.log(JSON.stringify({status:'PASS',settings:7,launchPlan:ack,launchPlanAckHash:ackHash,awsWrites:8},null,2));
 }finally{s3.destroy();}
}
main().catch((e:any)=>{console.error(redact({status:'STOPPED',error:e?.message??String(e)}));process.exitCode=1;});
