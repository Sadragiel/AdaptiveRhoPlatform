import {readFile,mkdir} from 'node:fs/promises';import {S3Client} from '@aws-sdk/client-s3';import {DynamoDBClient} from '@aws-sdk/client-dynamodb';import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {ScientificCampaignStoreV2} from './scientific-campaign-store-v2.js';import {runPilotExecutionHost,type PilotExecutionAssignment} from './pilot-execution-host.js';import {contentHash} from './cloud-worker-contract.js';
import {MAX_SCIENTIFIC_PILOT_WINDOW_SECONDS} from './scientific-pilot-timing-v2.js';
async function main(){
 if(process.argv.length!==3||process.argv[2]!=='--pilot-execution-v1')throw Error('explicit pilot execution mode required');
 const manifest=JSON.parse(await readFile('/app/runtime.json','utf8')),dll='/app/generator/AdaptiveRho.Cli.dll';
 if(manifest.pilot_execution_version!=='pre-pilot.execution.1'||!/^[a-f0-9]{40}$/.test(manifest.code_revision)||!/^sha256:[a-f0-9]{64}$/.test(manifest.generator_dll_sha256)||contentHash(await readFile(dll))!==manifest.generator_dll_sha256)throw Error('invalid immutable pilot execution runtime');
 const text=(key:string,re:RegExp)=>{const value=process.env[key];if(!value||/[\r\n]/.test(value)||!re.test(value))throw Error('invalid pilot execution environment');return value;};
 text('ADAPTIVE_RHO_SCIENTIFIC_STAGE',/^execution$/);const attempt=text('ADAPTIVE_RHO_SCIENTIFIC_ATTEMPT',/^execution-[01]$/),shard=Number(attempt.slice(-1)) as 0|1;
 const a:PilotExecutionAssignment={campaign:text('ADAPTIVE_RHO_SCIENTIFIC_CAMPAIGN',/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/),attempt,shard,
  configurationHash:text('ADAPTIVE_RHO_CONFIGURATION_HASH',/^sha256:[a-f0-9]{64}$/),dispatchHash:text('ADAPTIVE_RHO_DISPATCH_HASH',/^sha256:[a-f0-9]{64}$/),
  launchToken:text('ADAPTIVE_RHO_LAUNCH_TOKEN',/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),deadline:Number(text('ADAPTIVE_RHO_DEADLINE',/^[1-9][0-9]{0,12}$/)),bucket:text('ARTIFACT_BUCKET',/^adaptive-rho-dev-artifacts-[0-9]{12}-us-east-1$/)};
 const metadataUri=text('ECS_CONTAINER_METADATA_URI_V4',/^http:\/\/169\.254\.170\.2\/v4\/[A-Za-z0-9-]{1,160}$/),image=text('ADAPTIVE_RHO_IMAGE_DIGEST',/^sha256:[a-f0-9]{64}$/),remaining=a.deadline*1000-Date.now();if(remaining<1||remaining>MAX_SCIENTIFIC_PILOT_WINDOW_SECONDS*1000)throw Error('expired pilot assignment');
 const abort=new AbortController();process.once('SIGTERM',()=>abort.abort());process.once('SIGINT',()=>abort.abort());const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(remaining)]),options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:3000,requestTimeout:10000}},s3=new S3Client(options),db=new DynamoDBClient(options);
 try{await mkdir('/tmp/scientific',{recursive:true,mode:0o700});const store=new ScientificCampaignStoreV2(DynamoDBDocumentClient.from(db),'adaptive-rho-dev-control-metadata');
  await runPilotExecutionHost(store,s3,a,{image_digest:image,code_revision:manifest.code_revision,workspaceBase:'/tmp/scientific',metadataUri},{python:'/usr/local/bin/python',pythonSource:'/app/python',dotnet:'/usr/share/dotnet/dotnet',generatorDll:dll,generatorDllSha256:manifest.generator_dll_sha256,timeoutMilliseconds:Math.floor(remaining)},signal);console.log('pilot_execution_report_published');}
 finally{s3.destroy();db.destroy();}
}
main().catch(()=>{console.error('pilot_execution_worker_failed');process.exitCode=1;});
