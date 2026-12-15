/** Read-only continuation of the consumed run: six small pinned JSON files,
 * two existing Budgets and one monthly ledger. Never launches or writes AWS. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand,type GetObjectCommandOutput} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {inspectScientificBudgetEvidenceV2} from '../lib/scientific-budget-evidence-v2.js';
const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const dir=resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/operator');
const output=join(dir,'overhead-readback.redacted.json');assert(!existsSync(output),'use the saved receipt; no repeated collection');
const raw=readFileSync(join(dir,'result-extract.redacted.json'));
assert.equal(contentHash(raw),'sha256:582e0e2740b54158e031ae4709e8df04d66a275b066fd8d01eb8faccf10eb7c9');
const result=JSON.parse(raw.toString().replaceAll('<ACCOUNT_ID>',account));
assert.equal(result.campaign,'v2-74484543a86f468d9a9264ac4884a266');
const status=JSON.parse(readFileSync(join(dir,result.operatorStatusSource),'utf8').replaceAll('<ACCOUNT_ID>',account));
assert(status.status==='SUCCEEDED'&&status.safeClosureVerified&&status.artifactIntegrityVerified);
let operation='local',s3:S3Client|undefined,total=0;const documents:any={},sources:any={};
const scrub=(x:any)=>JSON.stringify(x,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,x:any)=>writeFileSync(join(dir,name),scrub(x),{flag:'wx'});
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:4e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function main(){
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['configure','export-credentials','--format','process']);
 s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken},requestHandler:{connectionTimeout:2000,requestTimeout:15000}});
 const requested=[['evaluation','runtime-benchmark.json'],['training','runtime.json'],['selection','runtime.json'],['execution','partition-0.json'],['execution','partition-1.json'],['execution','execution-attempts.json']];
 for(const [stage,path]of requested){
  const files=result.manifests[stage].files.filter((f:any)=>f.path===path);assert.equal(files.length,1);const f=files[0];assert(f.bytes>0&&f.bytes<=65536);
  assert(f.key.startsWith(`jobs/v2/${stage}/${result.campaign}/${result.configurationHash.slice(7)}/objects/`));
  operation='s3:GetObjectVersion '+f.key;
  const response:GetObjectCommandOutput=await s3.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,ExpectedBucketOwner:account,Key:f.key,VersionId:f.version_id}));
  assert.equal(response.VersionId,f.version_id);assert.equal(response.ContentLength,f.bytes);assert(response.Body);
  const chunks:Buffer[]=[];let count=0;const stream=response.Body as AsyncIterable<Uint8Array>&{destroy?:()=>void};
  try{for await(const chunk of stream){count+=chunk.length;assert(count<=f.bytes&&total+count<=131072);chunks.push(Buffer.from(chunk));}}finally{stream.destroy?.();}
  const bytes=Buffer.concat(chunks);assert.equal(count,f.bytes);assert.equal(contentHash(bytes),f.sha256);total+=count;
  documents[stage+'/'+path]=JSON.parse(bytes.toString('utf8'));sources[stage+'/'+path]=f;
 }
 const budgets:any={},budgetAssessment:any={};
 for(const [scope,name]of [['account','AdaptiveRhoPlatform-Monthly-20USD'],['dev','adaptive-rho-dev-monthly-5usd']] as const){
  budgets[scope]=cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]);
  // Staleness is reported, never silently converted to new-run readiness.
  try{budgetAssessment[scope]=inspectScientificBudgetEvidenceV2(budgets[scope],scope,Math.floor(Date.now()/1000),43200);}catch(e:any){budgetAssessment[scope]={ready:false,reason:e.message};}
 }
 const month=new Date().toISOString().slice(0,7);
 const ledger=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'MONTH#'+month},sk:{S:'EXECUTION_RESERVATIONS'}}),'--consistent-read']);
 assert.match(ledger.Item?.reserved_micro_usd?.N??'',/^\d+$/);const reservedMicroUsd=Number(ledger.Item.reserved_micro_usd.N);assert(Number.isSafeInteger(reservedMicroUsd));
 const receipt={at:new Date().toISOString(),campaign:result.campaign,sourceExtractHash:contentHash(raw),readOnly:true,awsWrites:0,newRuns:0,s3Reads:requested.length,downloadBytes:total,documents,sources,budgets,budgetAssessment,month,ledger,reservedMicroUsd,internalCapMicroUsd:4000000,internalRemainingMicroUsd:Math.max(0,4000000-reservedMicroUsd),actualRunBillingUsd:null,launchAuthorized:false};
 save('overhead-readback.redacted.json',receipt);console.log(scrub(receipt));
}
main().catch((e:any)=>{const r={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};save('STOPPED-overhead-'+randomUUID()+'.json',r);console.error(scrub(r));process.exitCode=1;}).finally(()=>s3?.destroy());
