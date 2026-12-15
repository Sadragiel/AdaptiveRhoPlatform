/** One-time repair for the cancelled acceptance campaign's unattached launch
 * reservation. It changes only EXECUTION_GLOBAL/CAPACITY.active 1 -> 0 after
 * proving the exact campaign is cancelled/expired, its parent is terminal,
 * and no ECS or scientific workflow is active. The historical campaign row is
 * deliberately not rewritten. The conditional UpdateItem fails if any other
 * admission changes active concurrently. No retry is configured. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,mkdirSync,openSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,TransactWriteCommand} from '@aws-sdk/lib-dynamodb';

const mode=process.argv[2];assert(['dry-run','apply'].includes(mode));assert.equal(process.argv.length,3);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const step5Recovery=process.env.RESEARCH_FAST_PATH_RECOVERY_V5==='1';
const logOptionsRecovery=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
assert(!(step5Recovery&&logOptionsRecovery),'select at most one recovery mode');
const approval=logOptionsRecovery?'RESEARCH-FAST-PATH-STEP5-CONTINUE-TO-COMPLETION-20261012':step5Recovery?'RESEARCH-FAST-PATH-STEP5-UPSTREAM-BINDING-REPAIR-AND-E2E-20261011':'RESEARCH-FAST-PATH-ORPHAN-CAPACITY-TRANSACTION-RECOVERY-20261011';
if(mode==='apply')assert.equal(process.env.RESEARCH_FAST_PATH_APPROVAL,approval,'exact repair approval required');
const campaign=logOptionsRecovery?'v2-adaptive-e2e-20261011221453':step5Recovery?'v2-adaptive-e2e-20261011185603':'v2-adaptive-acceptance-20260917',table='adaptive-rho-dev-control-metadata',region='us-east-1';
const out=join(root,'artifacts/research-fast-path/20261009-simplified-path',logOptionsRecovery?'step5-log-options-orphan-capacity-transaction-recovery-20261012':step5Recovery?'step5-upstream-binding-orphan-capacity-transaction-recovery-v2-20261011':'step4-orphan-capacity-transaction-recovery-20261011');
const sha=(v:string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const scrub=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
function save(name:string,value:unknown){mkdirSync(out,{recursive:true});const fd=openSync(join(out,name),'wx',0o600);
 try{writeSync(fd,scrub(value));fsyncSync(fd);}finally{closeSync(fd);}}
function cli(args:string[]){const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',timeout:90000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
 return raw.trim()?JSON.parse(raw):{};}
async function main(){
 const caller=cli(['sts','get-caller-identity']);assert.equal(caller.Account,account);
 assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 for(const status of ['RUNNING','PENDING']){const r=cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',status]);
  assert.deepEqual(r.taskArns,[]);assert(!r.nextToken);}
 for(const suffix of ['execution-smoke','experiment','control-smoke','scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion']){
  const r=cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']);
  assert.deepEqual(r.executions,[]);assert(!r.nextToken);}
 const executionArn=`arn:aws:states:${region}:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`;
 const parent=cli(['stepfunctions','describe-execution','--execution-arn',executionArn]);
 assert.equal(parent.status,'FAILED');
 assert.deepEqual(JSON.parse(parent.input),{schema_version:'2.0.0',experiment_id:campaign,
  configuration_hash:'sha256:41aa456efee500a3a09c11461bb53bf3c47946cc1ec24bb58d367c3d203a073e'});
 const credentials=cli(['configure','export-credentials','--format','process']),raw=new DynamoDBClient({region,maxAttempts:1,
  credentials:{accessKeyId:credentials.AccessKeyId,secretAccessKey:credentials.SecretAccessKey,sessionToken:credentials.SessionToken},
  requestHandler:{connectionTimeout:2000,requestTimeout:15000}}),ddb=DynamoDBDocumentClient.from(raw);
 try{
  const key={pk:`SCIENTIFIC_CAMPAIGN#${campaign}`,sk:'STATE'},globalKey={pk:'EXECUTION_GLOBAL',sk:'CAPACITY'};
  const campaignRow=(await ddb.send(new GetCommand({TableName:table,Key:key,ConsistentRead:true}))).Item;
  const global=(await ddb.send(new GetCommand({TableName:table,Key:globalKey,ConsistentRead:true}))).Item;
  assert(campaignRow&&global);assert.equal(campaignRow.version,'14B.campaign-store.2');
  assert.equal(campaignRow.revision,2);assert.equal(sha(campaignRow.canonical),campaignRow.digest);
  const snapshot=JSON.parse(campaignRow.canonical),attempts=snapshot.state.attempts;
  assert.equal(snapshot.state.cancelled,true);if(!step5Recovery&&!logOptionsRecovery)assert(snapshot.state.deadline<Math.floor(Date.now()/1000));
  assert.deepEqual(attempts,[{id:'generation-0',stage:'generation',taskArn:null,stopped:false}]);
  assert.equal(global.active,1);
  const evidence={schemaVersion:'research-fast-path.orphan-capacity-repair.1',approval,campaign,
   campaignRevision:campaignRow.revision,campaignDigest:campaignRow.digest,parentStatus:parent.status,
   campaignCancelled:true,campaignExpired:snapshot.state.deadline<Math.floor(Date.now()/1000),unattachedAttempts:1,ecsActive:0,workflowActive:0,
   globalActiveBefore:1,globalActiveAfter:0,historicalCampaignRowChanged:false,
   campaignReadbackBoundedImmediatelyBeforeWrite:true,maximumWrites:1};
  if(mode==='dry-run'){console.log(scrub({...evidence,status:'PASS_READ_ONLY',writes:0}));return;}
  save('intent.json',{...evidence,at:new Date().toISOString(),operation:'dynamodb:TransactWriteItems'});
  await ddb.send(new TransactWriteCommand({TransactItems:[
   {ConditionCheck:{TableName:table,Key:key,
    ConditionExpression:'#v = :v AND revision = :r AND digest = :d AND canonical = :c',
    ExpressionAttributeNames:{'#v':'version'},ExpressionAttributeValues:{
     ':v':campaignRow.version,':r':campaignRow.revision,':d':campaignRow.digest,':c':campaignRow.canonical}}},
   {Update:{TableName:table,Key:globalKey,
    UpdateExpression:'SET active = :zero',ConditionExpression:'active = :one',
    ExpressionAttributeValues:{':zero':0,':one':1}}}
  ]}));
  const after=(await ddb.send(new GetCommand({TableName:table,Key:globalKey,ConsistentRead:true}))).Item;
  const unchanged=(await ddb.send(new GetCommand({TableName:table,Key:key,ConsistentRead:true}))).Item;
  assert.equal(after?.active,0);assert.equal(unchanged?.revision,campaignRow.revision);
  assert.equal(unchanged?.digest,campaignRow.digest);assert.equal(unchanged?.canonical,campaignRow.canonical);
  const completion={...evidence,at:new Date().toISOString(),status:'COMPLETE',writes:1,strongReadback:true};
  const completionRaw=scrub(completion),completionHash=sha(completionRaw);
  save('completion.json',completion);console.log(JSON.stringify({status:'COMPLETE',approval,completionHash,writes:1}));
 }finally{raw.destroy();}
}
main().catch((error:any)=>{try{save('STOPPED-'+randomUUID()+'.json',{at:new Date().toISOString(),mode,error:error?.stderr?.toString()||error.message,stopped:true});}catch{}
 console.error(error?.stderr?.toString()||error);process.exitCode=1;});
