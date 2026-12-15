/** Read-only localization of the current Step 5 controller failure boundary. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {scientificLaunchRequestV2} from '../lib/scientific-launch-request-v2.js';
import {parseScientificWorkV2} from '../lib/scientific-work-contract-v2.js';

const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';
assert.match(account,/^\d{12}$/);
const campaign='v2-adaptive-e2e-20261011221453';
const child=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-launch:launch-fcbcd42f3ee49d22b3cec0e3d6813cf601e1c0096b76b94dbb3ff239577f8a9c`;
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],{
 encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}
}).trim()||'{}');
const key=(sk:string)=>JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${campaign}`},sk:{S:sk}});

const execution=cli(['stepfunctions','describe-execution','--execution-arn',child]);
assert.equal(execution.status,'FAILED');
const request=JSON.parse(execution.input),work=parseScientificWorkV2(request.body,request.stage);
const dispatchItem=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',key('DISPATCH#generation-0'),'--consistent-read']).Item;
assert(dispatchItem?.canonical?.S);
const dispatch=JSON.parse(dispatchItem.canonical.S).dispatch;
const definition=cli(['ecs','describe-task-definition','--task-definition',dispatch.task_definition]).taskDefinition;
const packet=JSON.parse(readFileSync(resolve(root,'artifacts/step14b/research-fast-path-step5-continuation-20261011T204742Z/packet.redacted.json'),'utf8'));
const host=packet.launch.network;
let requestResult:'PASS'|'FAIL'='PASS',requestError:string|undefined;
try{scientificLaunchRequestV2(work,'generation-0','01234567-89ab-4cde-8fab-0123456789ab',dispatch,dispatchItem.digest.S,host,definition);}
catch(error){requestResult='FAIL';requestError=(error as Error).message;}
const c=definition.containerDefinitions?.[0],volume=definition.volumes?.[0],mount=c?.mountPoints?.[0];
const expectedLogOptions={'awslogs-group':'/adaptive-rho/dev/scientific-v2/generation','awslogs-region':'us-east-1','awslogs-stream-prefix':'worker',mode:'non-blocking','max-buffer-size':'1m'};
const checks:Record<string,boolean>={
 oneVolume:definition.volumes?.length===1,volumeName:volume?.name==='scientific-scratch',volumeKeys:!Object.keys(volume??{}).some(k=>!['name','host'].includes(k)),volumeHost:!volume?.host||Object.keys(volume.host).length===0,
 oneMount:c?.mountPoints?.length===1,mountSource:mount?.sourceVolume==='scientific-scratch',mountPath:mount?.containerPath==='/tmp',mountReadonly:mount?.readOnly===false,noVolumesFrom:(c?.volumesFrom?.length??0)===0,
 arn:definition.taskDefinitionArn===dispatch.task_definition,family:definition.family==='adaptive-rho-dev-scientific-generation',revision:definition.revision===Number(dispatch.task_definition.split(':').at(-1)),active:definition.status==='ACTIVE',
 cpu:definition.cpu==='1024',memory:definition.memory==='2048',network:definition.networkMode==='awsvpc',compatibilities:JSON.stringify(definition.requiresCompatibilities)===JSON.stringify(['FARGATE']),
 architecture:definition.runtimePlatform?.cpuArchitecture==='X86_64',os:definition.runtimePlatform?.operatingSystemFamily==='LINUX',
 taskRole:definition.taskRoleArn===`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-generation-v2`,executionRole:definition.executionRoleArn===`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-image-pull-v2`,
 oneContainer:definition.containerDefinitions?.length===1,name:c?.name==='worker',essential:c?.essential===true,image:c?.image===`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${dispatch.image_digest}`,
 readonly:c?.readonlyRootFilesystem===true,user:c?.user==='65532:65532',notPrivileged:c?.privileged!==true,command:JSON.stringify(c?.command)===JSON.stringify(['--pilot-python-v1']),stopTimeout:c?.stopTimeout===30,
 init:c?.linuxParameters?.initProcessEnabled===true,capabilities:JSON.stringify(c?.linuxParameters?.capabilities?.drop)===JSON.stringify(['ALL']),logDriver:c?.logConfiguration?.logDriver==='awslogs',logOptions:JSON.stringify(c?.logConfiguration?.options)===JSON.stringify(expectedLogOptions),
 noEntry:(c?.entryPoint?.length??0)===0,noSecrets:(c?.secrets?.length??0)===0,noEnvironmentFiles:(c?.environmentFiles?.length??0)===0,noEnvironment:(c?.environment?.length??0)===0
};
const evidence={schemaVersion:'research-fast-path.step5-controller-boundary-diagnostic.1',status:'PASS_READ_ONLY_DIAGNOSTIC',campaign,childStatus:execution.status,durableBoundary:{inputBinding:true,dispatch:true,launchIntent:false},
 taskDefinitionArn:definition.taskDefinitionArn,command:definition.containerDefinitions?.[0]?.command,host,requestResult,requestError,
 failedChecks:Object.entries(checks).filter(([,ok])=>!ok).map(([name])=>name),observedLogOptions:c?.logConfiguration?.options,expectedLogOptions,
 diagnosis:requestResult==='PASS'&&Object.entries(checks).filter(([,ok])=>!ok).map(([name])=>name).join(',')==='logOptions'
  ? 'historical order-sensitive JSON object comparison rejected an exact key/value set with different insertion order'
  : 'unexpected diagnostic boundary',
 semanticRepair:'compare the exact log-option key set and values independent of object insertion order',awsWrites:0};
assert.equal(evidence.diagnosis,'historical order-sensitive JSON object comparison rejected an exact key/value set with different insertion order');
const directory=join(root,'artifacts/research-fast-path/20261009-simplified-path',`step5-controller-boundary-diagnostic-${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')}`);
mkdirSync(directory,{recursive:false});
const raw=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const fd=openSync(join(directory,'evidence.json'),'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
const evidenceHash='sha256:'+createHash('sha256').update(raw).digest('hex');
console.log(JSON.stringify({...evidence,directory:relative(root,directory).replaceAll('\\','/'),evidenceHash},null,2));
