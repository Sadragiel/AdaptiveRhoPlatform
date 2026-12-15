/** One bounded read-only extraction after the operator has verified all artifact
 * bytes and safe closure. Not a repeated full dataset/model download. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,existsSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseStageManifestV2,type StageManifestV2} from '../lib/scientific-stage-inputs-v2.js';
import {identifyScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {scientificStagesV2,type ScientificStageV2} from '../lib/scientific-work-contract-v2.js';

const [account,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);
const dir=resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266/operator');
const load=(name:string)=>JSON.parse(readFileSync(join(dir,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
assert(existsSync(join(dir,'RUN_APPROVAL.md')));assert(!existsSync(join(dir,'result-extract.redacted.json')),'use existing verified extraction, do not repeat');
const packet=load('packet.redacted.json');assert.equal(identifyScientificOperatorPlanV2(packet.plan).planHash,'sha256:62b88b278bb304d93a1a9e5600a9e797cfb18f9557d20e052df8a399c203de3f');
const receipts=readdirSync(dir).filter(n=>n.startsWith('status-')&&n.endsWith('.json')).map(n=>({name:n,value:load(n)})).filter(r=>r.value.safeClosureVerified&&r.value.artifactIntegrityVerified&&r.value.status==='SUCCEEDED');
assert.equal(receipts.length,1,'one complete operator verification required');const status=receipts[0].value;
assert.equal(status.campaign,packet.plan.budget.launch.campaignId);assert.deepEqual(status.artifacts.map((r:any)=>r.stage),scientificStagesV2);
let operation='local',s3:S3Client|undefined,total=0,requests=0;
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(dir,name),scrub(v),{flag:'wx'});
function cli(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:4e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
async function read(key:string,version:string,sha:string,bytes?:number){
 assert(key.startsWith('jobs/v2/')&&key.includes('/'+status.campaign+'/'));assert(!bytes||bytes<=262144);assert(++requests<=20);
 operation='s3:GetObjectVersion '+key;const r=await s3!.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,Key:key,VersionId:version,ExpectedBucketOwner:account}));
 assert.equal(r.VersionId,version);assert(r.Body&&r.ContentLength!==undefined&&r.ContentLength<=262144);if(bytes!==undefined)assert.equal(r.ContentLength,bytes);
 const chunks:Buffer[]=[];let size=0;const stream=r.Body as AsyncIterable<Uint8Array>&{destroy?:()=>void};
 try{for await(const b of stream){size+=b.length;assert(size<=262144&&total+size<=2000000);chunks.push(Buffer.from(b));}}finally{stream.destroy?.();}
 const body=Buffer.concat(chunks);assert.equal(size,r.ContentLength);assert.equal(contentHash(body),sha);total+=size;return body;
}
async function main(){
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const c=cli(['configure','export-credentials','--format','process']);s3=new S3Client({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken},requestHandler:{connectionTimeout:2000,requestTimeout:15000}});
 const manifests={} as Record<ScientificStageV2,StageManifestV2>;
 for(const [i,ref]of status.artifacts.entries())manifests[ref.stage as ScientificStageV2]=parseStageManifestV2(await read(ref.key,ref.version_id,ref.sha256),ref,packet.plan.budget.envelope.stages[ref.stage].imageDigest,status.artifacts.slice(0,i));
 const documents:Record<string,any>={},sources:Record<string,any>={};
 async function document(stage:ScientificStageV2,path:string){const f=manifests[stage].files.find(f=>f.path===path);assert(f,'missing '+stage+'/'+path);const data=JSON.parse((await read(f.key,f.version_id,f.sha256,f.bytes)).toString('utf8'));documents[stage+'/'+path]=data;sources[stage+'/'+path]=f;return data;}
 await document('generation','manifest.json');await document('training','manifest.json');await document('training','dataset-metadata.json');await document('training','metrics.json');
 const held=await document('selection','v2-held-out.json');assert.equal(typeof held.context_path,'string');
 const context=await document('generation',held.context_path);assert.equal(sources['generation/'+held.context_path].sha256,held.context_sha256);
 const aggregate=await document('execution','result.json'),report=await document('reduction','result.json');
 assert.equal(report.experiment_id,status.campaign);assert.equal(report.configuration_hash,packet.plan.budget.launch.configurationHash);assert.deepEqual(report.solver_result,aggregate);assert.equal(report.solver_equation_verified,true);assert.equal(report.aws_executed,true);
 assert.equal(report.model_sha256,manifests.training.files.find(f=>f.path==='accepted-model.onnx')!.sha256);
 const result={at:new Date().toISOString(),campaign:status.campaign,configurationHash:packet.plan.budget.launch.configurationHash,operatorStatusSource:receipts[0].name,sourceBytesVerified:true,redactedDerivative:true,readOnly:true,downloadBytes:total,s3Reads:requests,manifests,sources,documents,context,aggregate,report,independentLocalEquationVerified:false};
 save('result-extract.redacted.json',result);console.log(scrub({at:result.at,downloadBytes:total,s3Reads:requests,report,independentLocalEquationVerified:false}));
}
main().catch((e:any)=>{const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-extract-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;}).finally(()=>s3?.destroy());
