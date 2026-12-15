/** Read-only, token-free evidence that the exact failed controller event validates locally. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {makeRegisteredScientificUpstreamV2} from '../lib/scientific-upstream-host-v2.js';
import {parseScientificUpstreamProfileV2,readScientificUpstreamRegistryItemV2} from '../lib/scientific-upstream-registry-v2.js';

assert.equal(process.argv.length,2);const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';assert.match(account,/^\d{12}$/);
const campaign='v2-adaptive-e2e-20261011185603',child=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-launch:launch-f9edd253336be1ac188a7cc1006ae7a56044aff5d3416a52a3db9b79a2009210`;
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const sha=(v:string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
async function main(){
 const fn=cli(['lambda','get-function','--function-name','adaptive-rho-dev-scientific-controller:7']),vars=fn.Configuration.Environment.Variables,
  profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
 assert.equal(profile.campaignId,campaign);assert.equal(fn.Configuration.FunctionArn,`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:7`);
 const item=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`},sk:{S:'BINDING'}}),'--consistent-read']).Item;
 const row=Object.fromEntries(Object.entries(item).map(([k,v]:[string,any])=>[k,v.S??Number(v.N)])),binding=readScientificUpstreamRegistryItemV2(profile,row);assert.equal(binding.launch.controllerArn,fn.Configuration.FunctionArn);
 const execution=cli(['stepfunctions','describe-execution','--execution-arn',child]),events=cli(['stepfunctions','get-execution-history','--execution-arn',child,'--max-results','100','--reverse-order']).events,
  scheduled=events.find((e:any)=>e.type==='TaskScheduled'&&e.taskScheduledEventDetails?.resourceType==='lambda'&&e.taskScheduledEventDetails?.resource==='invoke');assert(scheduled);
 const payload=JSON.parse(scheduled.taskScheduledEventDetails.parameters).Payload;
 const handler=makeRegisteredScientificUpstreamV2('controller',vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,
  ()=>({read:async()=>structuredClone(row),close(){}}),()=>async()=>({accepted:true}),()=>Math.floor(new Date(execution.startDate).getTime()/1000)+1);
 assert.deepEqual(await handler(payload,{functionVersion:'7',invokedFunctionArn:fn.Configuration.FunctionArn,getRemainingTimeInMillis:()=>30000} as any),{accepted:true});
 const evidence={schemaVersion:'research-fast-path.step5-controller-event-replay.1',observedAt:new Date().toISOString(),campaign,controllerArn:fn.Configuration.FunctionArn,
  controllerCodeSha256:fn.Configuration.CodeSha256,profileHash:vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,bindingDigest:row.digest,childExecutionArn:child,childStatus:execution.status,
  exactScheduledPayloadReplay:true,callbackTokenPersisted:false,awsWrites:0};
 const directory=join(root,'artifacts/research-fast-path/20261009-simplified-path',`step5-controller-event-replay-${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')}`);mkdirSync(directory,{recursive:false});
 const raw=JSON.stringify(evidence,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',path=join(directory,'replay.redacted.json'),fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({status:'PASS_EXACT_CONTROLLER_EVENT_REPLAY',directory:relative(root,directory).replaceAll('\\','/'),evidenceHash:sha(raw),awsWrites:0},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
