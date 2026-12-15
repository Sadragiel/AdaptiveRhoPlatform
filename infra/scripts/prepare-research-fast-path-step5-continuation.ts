/** Fresh read-only materialization of the final Step 5 routing/operator run. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,writeSync} from 'node:fs';
import {dirname,join,relative,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {planResearchFastPathRouting} from '../lib/research-fast-path-routing.js';
import {assertResearchFastPathRuntimeIam} from '../lib/research-fast-path-runtime-iam.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {pilotRunCostV1} from '../lib/pilot-run-cost.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {scientificUpstreamPoliciesV2} from '../lib/scientific-upstream-policies-v2.js';
import {parseScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {assertValidatorConfigurationChainV2} from '../lib/scientific-active-campaign-rebind-v2.js';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';
import {researchFastPathQualifiedRateIdV2} from '../lib/research-fast-path-adaptive-parent-binding.js';
import {assertInitialExecutionTemplateChain} from '../lib/research-fast-path-initial-execution-template.js';
import {scientificCycleAccountBudgetMatches,scientificCycleAccountLimitMicroUsd,scientificCycleDevLimitMicroUsd} from '../lib/scientific-budget-evidence-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';
assert.match(account,/^\d{12}$/);
const qualifiedPacketRelative=process.env.RESEARCH_FAST_PATH_QUALIFIED_PACKET??'';
assert(!qualifiedPacketRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(qualifiedPacketRelative),'qualified packet must be repository-relative');
const qualifiedPacketPath=qualifiedPacketRelative?join(root,qualifiedPacketRelative):'';
const qualifiedPacket=qualifiedPacketPath?parseResearchFastPathQualifiedPacket(JSON.parse(readFileSync(qualifiedPacketPath,'utf8'))):undefined;
const initialQualifiedWindow=!!qualifiedPacket&&[
 'research-fast-path.qualified-e2e-packet.2',
 'research-fast-path.qualified-e2e-packet.3',
].includes(qualifiedPacket.schemaVersion);
const recoveryV5=process.env.RESEARCH_FAST_PATH_RECOVERY_V5==='1';
const recoveryV6=process.env.RESEARCH_FAST_PATH_RECOVERY_V6==='1';
const workerIamRecovery=process.env.RESEARCH_FAST_PATH_WORKER_IAM_RECOVERY==='1';
const finalizerIamRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_IAM_RECOVERY==='1';
const finalizerRoleRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ROLE_IAM_RECOVERY==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const validatorIamRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_IAM_RECOVERY==='1';
const validatorBindingRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_BINDING_RECOVERY==='1';
const validatorRuntimeRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_RUNTIME_RECOVERY==='1';
const launchPlanBindingRecovery=process.env.RESEARCH_FAST_PATH_LAUNCH_PLAN_BINDING_RECOVERY==='1';
const runtimeVersionIamRecovery=process.env.RESEARCH_FAST_PATH_RUNTIME_VERSION_IAM_RECOVERY==='1';
const runtimeWindowRenewal=process.env.RESEARCH_FAST_PATH_RUNTIME_WINDOW_RENEWAL==='1';
const windowInvocation=process.env.RESEARCH_FAST_PATH_WINDOW_INVOCATION??'';
const initialWindowContractRecovery=process.env.RESEARCH_FAST_PATH_INITIAL_WINDOW_CONTRACT_RECOVERY==='1';
const unregisteredWindowRenewal=process.env.RESEARCH_FAST_PATH_UNREGISTERED_WINDOW_RENEWAL==='1';
const unregisteredRoutingWindowRenewal=process.env.RESEARCH_FAST_PATH_UNREGISTERED_ROUTING_WINDOW_RENEWAL==='1';
const parentStaticSuffixRepair=process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_REPAIR==='1';
const parentStaticSuffixAttempt=process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_ATTEMPT??'';
// A funded renewal replaces an existing routing row. An unregistered JIT
// renewal normally inserts the campaign's first routing row after static
// prep. A separately approved recovery may renew an already inserted route
// while every paid campaign/grant identity is still absent.
const routingWindowRenewal=runtimeWindowRenewal||unregisteredRoutingWindowRenewal;
assert(!windowInvocation||/^[a-z0-9][a-z0-9-]{0,63}$/.test(windowInvocation));
if(initialWindowContractRecovery){assert(qualifiedPacket);assert(windowInvocation);assert.equal(process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH,'sha256:0df2ae9ed5d03d03133a348360d9a540cbde63277418a40cc61854de7200f19e');}
if(unregisteredWindowRenewal){assert(qualifiedPacket);assert(windowInvocation);assert.match(process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/);}
if(parentStaticSuffixRepair){assert(unregisteredWindowRenewal);assert.match(parentStaticSuffixAttempt,/^[a-z0-9][a-z0-9-]{0,63}$/);assert.match(process.env.RESEARCH_FAST_PATH_PARENT_STATIC_SUFFIX_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/);}
if(unregisteredRoutingWindowRenewal){
 assert(qualifiedPacket);assert(windowInvocation);
 assert.match(process.env.RESEARCH_FAST_PATH_PARENT_WINDOW_REBIND_PROPOSAL_HASH??'',/^sha256:[a-f0-9]{64}$/);
 assert.match(process.env.RESEARCH_FAST_PATH_APPROVED_ROUTING_OLD_DIGEST??'',/^sha256:[a-f0-9]{64}$/);
}
const alignedDeadlineRaw=process.env.RESEARCH_FAST_PATH_ADAPTIVE_DEADLINE_ALIGNMENT??'';
const alignedDeadline=alignedDeadlineRaw===''?undefined:Number(alignedDeadlineRaw);
if(alignedDeadline!==undefined){
 assert(qualifiedPacket&&runtimeVersionIamRecovery,'deadline alignment is limited to the qualified runtime-IAM recovery path');
 assert.equal(alignedDeadline,1794321961,'exact approved adaptive deadline required');
}
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';assert(proposalAttempt===''||/^[a-z0-9][a-z0-9-]{0,31}$/.test(proposalAttempt));
const resilientPilot=!!qualifiedPacket||process.env.RESEARCH_FAST_PATH_RESILIENT_PILOT==='1'||workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery;
assert([recoveryV5,recoveryV6,process.env.RESEARCH_FAST_PATH_RESILIENT_PILOT==='1',workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length<=1,'only one recovery path may be selected');
const campaign=qualifiedPacket?.context.campaignId??(validatorRuntimeRecovery?'v2-adaptive-e2e-20261106130000':validatorBindingRecovery?'v2-adaptive-e2e-20261106150000':validatorIamRecovery?'v2-adaptive-e2e-20261106090000':observerRaceRecovery?'v2-adaptive-e2e-20261105160000':finalizerRoleRecovery?'v2-adaptive-e2e-20261105050000':finalizerIamRecovery?'v2-adaptive-e2e-20261105030000':workerIamRecovery?'v2-adaptive-e2e-20261105120000':resilientPilot?'v2-adaptive-e2e-20261103130000':recoveryV6?'v2-adaptive-e2e-20261012002000':recoveryV5?'v2-adaptive-e2e-20261011221453':'v2-adaptive-e2e-20261011185603'),base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const oldPacketPath=qualifiedPacket?join(root,qualifiedPacket.sourceReceipt.operatorPacket.path):join(root,'artifacts/pre-pilot/technical-e2e-post-register-recovery-proposal-ae7d163a-3354-4c4a-8864-fe831a8bb106/packet.json');
const launchPath=qualifiedPacket?join(root,qualifiedPacket.artifacts.launchPlan.path):join(base,validatorRuntimeRecovery?'step5-validator-runtime-materialization-20261106/launch-plan.redacted.json':validatorBindingRecovery?'step5-validator-binding-materialization-20261106/launch-plan.redacted.json':validatorIamRecovery?'step5-validator-iam-materialization-20261106/launch-plan.redacted.json':observerRaceRecovery?'step5-observer-race-materialization-20261105/launch-plan.redacted.json':finalizerRoleRecovery?'step5-finalizer-role-iam-materialization-20261105/launch-plan.redacted.json':finalizerIamRecovery?'step5-finalizer-companion-iam-materialization-20261105/launch-plan.redacted.json':workerIamRecovery?'step5-worker-iam-materialization-20261105/launch-plan.redacted.json':resilientPilot?'step5-resilient-pilot-materialization-20261103/launch-plan.redacted.json':recoveryV6?'step5-log-options-materialization-20261012/launch-plan.redacted.json':recoveryV5?'step5-upstream-binding-materialization-20261011/launch-plan.redacted.json':'step5-campaign-materialization-20261011/launch-plan.redacted.json');
const completionPath=join(base,'step5-runtime-iam-amendment-execution-20261011/completion.json');
const completionFileHash='sha256:3a53e2aa547e271c2b791ee6228eea976616e556a58d099c03a02fe66565d324';
const completionContentHash='sha256:5d6c3a63d79eaacc110582630a5351694c8d248e287b9d2ca1df330a52cb53d8';
const templateHash='sha256:da6cc4549b9f84551834447a7d3b5e057c3676286604f43f7511e9cd3141958b';
const sha=(v:Buffer|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const parse=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const template=(stack:string)=>{const raw=cli(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original']).TemplateBody;return typeof raw==='string'?JSON.parse(raw):raw;};
const select=(o:any,keys:string[])=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
const fnFields=['FunctionArn','Version','CodeSha256','Runtime','Role','Handler','Timeout','MemorySize','Environment','Architectures','PackageType','VpcConfig','EphemeralStorage'];
const wfFields=['stateMachineArn','definition','roleArn','type','loggingConfiguration','tracingConfiguration'];
function save(path:string,value:unknown){const raw=JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',fd=openSync(path,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}return sha(raw);}

async function main(){
 let deploymentCompletionHash=completionContentHash;
 let recoveryChain:any=undefined;
 if(recoveryV5||recoveryV6||resilientPilot){
  if(qualifiedPacket){const expected=process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH;assert.match(expected??'',/^sha256:[a-f0-9]{64}$/);const completion=parse(join(dirname(qualifiedPacketPath),'..','completion.json'));assert.equal(completion.sourcePacketSha256,expected,'qualified materialization approval mismatch');assert.equal(completion.derivedPacket.sha256,sha(readFileSync(qualifiedPacketPath)),'derived qualified packet mismatch');}
  else if(validatorRuntimeRecovery||validatorBindingRecovery||validatorIamRecovery||observerRaceRecovery||finalizerRoleRecovery||finalizerIamRecovery){const expected=process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH;assert.match(expected??'',/^sha256:[a-f0-9]{64}$/);const dir=(validatorRuntimeRecovery?'step5-validator-runtime-recovery-proposal-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-proposal-20261106':validatorIamRecovery?'step5-validator-iam-recovery-proposal-20261106':observerRaceRecovery?'step5-observer-race-recovery-proposal-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-proposal-20261105':'step5-finalizer-companion-iam-recovery-proposal-20261105')+(proposalAttempt?`-${proposalAttempt}`:'');assert.equal(sha(readFileSync(join(base,dir,'packet.json'))),expected);}
  else if(workerIamRecovery)assert.equal(sha(readFileSync(join(base,'step5-worker-iam-recovery-proposal-attempt3-20261105/packet.json'))),'sha256:fdc820baefb1ad4f83a062e2b337ab879ba3732e2e9ead00e36ab272db7fca4f');
  else if(resilientPilot)assert.equal(sha(readFileSync(join(base,'step5-resilient-pilot-recovery-20261103/packet.json'))),'sha256:68a749891b35049501b54f6a2d6450b7b09e65cc47d3f4c1f7700b41a5e2ff1f');
  else if(recoveryV6)assert.equal(sha(readFileSync(join(base,'step5-log-options-registered-hosts-rollback-recovery-proposal-20261012/packet.json'))),'sha256:30109f4c2a713cc44a1e7edb9fb1e8dbc362b53cd5c0cd1452dcbe2595357b88');
  else assert.equal(sha(readFileSync(join(base,'step5-upstream-binding-recovery-proposal-v5-20261011/packet.json'))),'sha256:3ebce8b656ac2f8b4f0eb59d46c23443742dd85de316b8af6a4c3c56704b31cd');
  const run=qualifiedPacket?join(base,`qualified-e2e-${campaign}`):join(base,validatorRuntimeRecovery?'step5-validator-runtime-six-stage-execution-20261106':validatorBindingRecovery?'step5-validator-binding-six-stage-execution-20261106':validatorIamRecovery?'step5-validator-iam-six-stage-execution-20261106':observerRaceRecovery?'step5-observer-race-six-stage-execution-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-six-stage-execution-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-six-stage-execution-20261105':workerIamRecovery?'step5-worker-iam-six-stage-execution-20261105':resilientPilot?'step5-resilient-pilot-six-stage-20261103':recoveryV6?'step5-log-options-six-stage-execution-20261012':'step5-upstream-binding-six-stage-execution-20261011');
   recoveryChain=Object.fromEntries(['validator','finalizer','companion','registered-hosts','remaining-workflows','parent'].map(stage=>{
    const observerRecovery='registered-hosts-observer-race-recovery',legacyRecovery=recoveryV6?'registered-hosts-rollback-recovery':'registered-hosts-artifact-read-recovery';
    const finalizerArtifactRecovery='finalizer-artifact-read-recovery';
     const planRecovery=stage==='registered-hosts'?'registered-hosts-plan-binding-recovery':stage==='remaining-workflows'?'remaining-workflows-plan-binding-recovery':stage==='parent'?'parent-plan-binding-recovery':'';
      const directory=stage==='parent'&&parentStaticSuffixRepair?`parent-static-suffix-repair-${parentStaticSuffixAttempt}`:
       (launchPlanBindingRecovery||runtimeVersionIamRecovery)&&planRecovery&&existsSync(join(run,planRecovery,'completion.json'))?planRecovery:
       stage==='finalizer'&&existsSync(join(run,finalizerArtifactRecovery,'completion.json'))?finalizerArtifactRecovery:
      stage==='registered-hosts'&&observerRaceRecovery&&existsSync(join(run,observerRecovery,'completion.json'))?observerRecovery:
      stage==='registered-hosts'&&existsSync(join(run,legacyRecovery,'completion.json'))?legacyRecovery:stage;
    return[stage,parse(join(run,directory,'completion.json'))];
  }));
  const chain=recoveryChain;
  for(const [stage,c] of Object.entries(chain) as [string,any][]){assert.equal(c.stage,stage);assert.equal(c.stackStatus,'UPDATE_COMPLETE');}
    const runtimeIam=(recoveryV6||resilientPilot)?runtimeVersionIamRecovery?(()=>{const prior=parse(join(run,'registered-hosts','completion.json')),plan=chain['registered-hosts'],current=parse(join(run,'runtime-version-iam-recovery','completion.json'));return{...current,runtimeIamDocumentHashes:{...prior.runtimeIamDocumentHashes,...plan.runtimeIamDocumentHashes,...current.runtimeIamDocumentHashes},workerRuntimeIamDocumentHashes:prior.workerRuntimeIamDocumentHashes};})():launchPlanBindingRecovery?(()=>{const prior=parse(join(run,'registered-hosts','completion.json')),current=chain['registered-hosts'];return{...current,runtimeIamDocumentHashes:{...prior.runtimeIamDocumentHashes,...current.runtimeIamDocumentHashes},workerRuntimeIamDocumentHashes:prior.workerRuntimeIamDocumentHashes};})():chain['registered-hosts']:parse(join(base,'step5-upstream-binding-runtime-iam-execution-20261011/completion.json'));
  if(!(recoveryV6||resilientPilot))assert.equal(runtimeIam.status,'COMPLETE');
  else {
    const recordedRuntimeIamDocuments=Object.keys(runtimeIam.runtimeIamDocumentHashes).length;
    if(qualifiedPacket)assert([10,12].includes(recordedRuntimeIamDocuments),'qualified runtime-IAM evidence must record ten changed documents plus up to two exact no-op workflow roles');
    else assert.equal(recordedRuntimeIamDocuments,
      (workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?12:6);
  }
  deploymentCompletionHash=hash({chain,runtimeIam});
 }else{
  assert.equal(sha(readFileSync(completionPath)),completionFileHash,'runtime-IAM completion bytes changed');
  const completion=parse(completionPath);assert.equal(completion.templateHash,templateHash);assert.equal(hash(completion),completionContentHash);
 }
 const caller=cli(['sts','get-caller-identity']);assert.equal(caller.Account,account);assert.match(caller.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const stackState:any={};for(const stack of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane']){const state=cli(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0];assert.equal(state.StackStatus,'UPDATE_COMPLETE');stackState[stack]=state.StackStatus;}
 for(const desired of ['RUNNING','PENDING'])assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
 for(const suffix of ['adaptive-controller','execution-smoke','scientific-finalizer-companion','scientific-launch','scientific-observer','scientific-v2','experiment','control-smoke'])
  assert.deepEqual(cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
 let existingRouting:any=undefined;const existingFundedRows:any={};
 const targetKeys:[string,string,string][]=[['campaign',`SCIENTIFIC_CAMPAIGN#${campaign}`,'STATE'],['admission',`ADMISSION#${campaign}`,'STATE'],
  ['validator',`SCIENTIFIC_VALIDATOR_GRANT#${campaign}`,'VALIDATOR_GRANT'],['observer',`SCIENTIFIC_OBSERVER_GRANT#${campaign}`,'OBSERVER_GRANT'],
  ['launch',`SCIENTIFIC_LAUNCH_GRANT#${campaign}`,'LAUNCH_GRANT'],['routing',`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`,'BINDING']];
 for(const [name,pk,sk] of targetKeys){
  const row=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']);
  if((alignedDeadline!==undefined||routingWindowRenewal)&&sk==='BINDING'){
   assert(row.Item,'routing alignment requires the exact existing item');existingRouting=row.Item;
    const approvedDigest=windowInvocation==='post-static-20261118'
     ?'sha256:8cd54ce2fcbfaa648f1c593413fe41877458431a66cee1401486f58253415eea'
     :windowInvocation==='canonical-observer-20261110'
     ?'sha256:405964a92f84613a710de9b32ab94f8494d2391a536bda9388895483d1609254'
     :['future-start-20261110','funded-atomic-20261110'].includes(windowInvocation)
     ?'sha256:e5f206abb4d56564f06d4b39d48770433143192929d8285b336500d30d314d78'
     :windowInvocation==='fifth-renewal-20261110'
     ?'sha256:db27427ff7e80a5fbca2be59f4539e9787b7e68e12be0b2ba9dcc210a220800e'
     :windowInvocation==='fourth-renewal-20261110'
     ?'sha256:631f943f4555769dd9db2b43627baa9abda4d271d8e7e29c1ea8c3433a9583f5'
     :windowInvocation==='third-renewal-20261110'
      ?'sha256:78d1755e57d8a845c475c2ca4edf10d7a9459947035b62b96615c6ce6433724c'
      :(process.env.RESEARCH_FAST_PATH_APPROVED_ROUTING_OLD_DIGEST??'');
    assert.match(approvedDigest,/^sha256:[a-f0-9]{64}$/,'exact existing routing digest approval required');
    assert.equal(row.Item.digest?.S,approvedDigest,'existing routing digest differs from approval');
  }else if(runtimeWindowRenewal){
   assert(row.Item,`funded-window renewal requires existing ${name}`);existingFundedRows[name]=row.Item;
  }else assert.equal(row.Item,undefined,`target identity exists: ${pk}`);}
 const budgets=cli(['budgets','describe-budgets','--account-id',account]).Budgets;
 const reviewedCycle=qualifiedPacket?.adaptive?.cycleCostReview;
 let cycleCostReview;
 if(reviewedCycle){
  const bytes=readFileSync(join(root,reviewedCycle.path));assert.equal(sha(bytes),reviewedCycle.sha256);
  cycleCostReview=JSON.parse(bytes.toString('utf8'));assert.equal(cycleCostReview.campaignId,campaign);
 }
 const devLimit=scientificCycleDevLimitMicroUsd(cycleCostReview)/1_000_000,accountLimit=scientificCycleAccountLimitMicroUsd(cycleCostReview)/1_000_000;
 for(const [name,limit]of[['AdaptiveRhoPlatform-Monthly-20USD',accountLimit],['adaptive-rho-dev-monthly-5usd',devLimit]]as const){const budget=budgets.find((x:any)=>x.BudgetName===name);assert(budget&&(name==='AdaptiveRhoPlatform-Monthly-20USD'?scientificCycleAccountBudgetMatches(cycleCostReview,Number(budget.BudgetLimit.Amount)):Number(budget.BudgetLimit.Amount)===limit)&&Number(budget.CalculatedSpend.ActualSpend.Amount)<limit,`budget mismatch: ${name}`);}
 const execution=template('AdaptiveRhoPlatform-dev-ExecutionPlane'),control=template('AdaptiveRhoPlatform-dev-ControlPlane');
 const qualifiedRun=join(base,`qualified-e2e-${campaign}`);
 const recoveredCore=initialQualifiedWindow&&existsSync(join(qualifiedRun,'adaptive-core-recovery','completion.json'));
 const initialCoreDirectory=recoveredCore?'adaptive-core-recovery':'adaptive-core';
 const initialPredictions=recoveredCore?'adaptive-predictions-recovery.json':'adaptive-predictions.json';
 if(recoveryV5||recoveryV6||resilientPilot){
    if(recoveryV6||resilientPilot){
     const run=join(base,`qualified-e2e-${campaign}`);
     const scientificSuffixHash=recoveryChain['remaining-workflows'].templateHash;
     if(runtimeWindowRenewal||initialWindowContractRecovery||unregisteredWindowRenewal||unregisteredRoutingWindowRenewal){
      assert.equal(hash(execution),parse(join(run,windowInvocation?`adaptive-launch-window-${windowInvocation}`:'adaptive-launch-window','completion.json')).templateHash);
     }else if(initialQualifiedWindow){
      assertInitialExecutionTemplateChain(hash(execution),scientificSuffixHash,()=>({
       corePlan:parse(join(run,initialCoreDirectory,'metadata.json')),
       coreReceipt:parse(join(run,initialCoreDirectory,'completion.json')),
       launchPlan:parse(join(run,'adaptive-launch','metadata.json')),
       launchReceipt:parse(join(run,'adaptive-launch','completion.json')),
      }));
     }else{
      assert.equal(hash(execution),runtimeVersionIamRecovery?parse(join(run,'runtime-version-iam-recovery','completion.json')).templateHash:scientificSuffixHash);
     }
    }
  else assert.equal(hash(execution),parse(join(base,'step5-upstream-binding-runtime-iam-execution-20261011/completion.json')).templateHash);
   assert.equal(hash(control),parentStaticSuffixRepair
    ?parse(join(base,`qualified-e2e-${campaign}`,`parent-static-suffix-repair-${parentStaticSuffixAttempt}`,'completion.json')).templateHash
    :(runtimeWindowRenewal||initialWindowContractRecovery||unregisteredWindowRenewal||unregisteredRoutingWindowRenewal)?parse(join(base,`qualified-e2e-${campaign}`,`parent-window-rebind-${windowInvocation}`,'completion.json')).templateHash:recoveryChain['parent'].templateHash);
 }else assert.equal(hash(execution),templateHash);
 const vars=execution.Resources.ScientificV2ControllerFunction.Properties.Environment.Variables,
  profile=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH),launch=parse(launchPath);
 assert.equal(profile.campaignId,campaign);assert.equal(launch.campaignId,campaign,'launch-plan campaign mismatch');
 assert.equal(launch.configurationHash,profile.configurationHash,'launch-plan/profile configuration mismatch');
 assert.equal(sha(Buffer.from(JSON.stringify(launch))),profile.plan.sha256);assert.equal(Buffer.byteLength(JSON.stringify(launch)),profile.plan.bytes);
 const sourceOperator=parse(oldPacketPath);
 const sourceRouting=qualifiedPacket?parse(join(root,qualifiedPacket.sourceReceipt.routing.path)):undefined;
 const old=qualifiedPacket?{operator:sourceOperator,routingRenewal:{profile:sourceRouting.profile,after:sourceRouting.binding}}:sourceOperator;
 const versions=(recoveryV5||recoveryV6||resilientPilot)?(()=>{const hosts=recoveryChain['registered-hosts'].qualifiedVersions,workflows=recoveryChain['remaining-workflows'].qualifiedVersions;return{controller:hosts.controller,observer:hosts.observer,dispatcher:hosts.dispatcher,observerWorkflow:workflows.observer,launchWorkflow:workflows.launch};})():{controller:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-controller:7`,observer:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-observer:6`,dispatcher:`arn:aws:lambda:${region}:${account}:function:adaptive-rho-dev-scientific-dispatcher:8`,observerWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-observer:6`,launchWorkflow:`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-launch:7`};
 const windowPrediction=(runtimeWindowRenewal||initialWindowContractRecovery||unregisteredWindowRenewal||unregisteredRoutingWindowRenewal)
  ?parse(join(base,`qualified-e2e-${campaign}`,windowInvocation?`adaptive-window-predictions-${windowInvocation}.json`:'adaptive-window-predictions.json'))
  :initialQualifiedWindow?parse(join(qualifiedRun,initialPredictions)):undefined;
 const shortRuntimeWindow=runtimeWindowRenewal||initialWindowContractRecovery||unregisteredWindowRenewal||unregisteredRoutingWindowRenewal||initialQualifiedWindow;
 const now=Math.floor(Date.now()/1000),deadline=windowPrediction?.deadline??alignedDeadline??now+57600,rateExpiry=windowPrediction?deadline+3600:alignedDeadline!==undefined?1794328182:deadline+3600,rateId=recoveryV5?'aws-public-technical-e2e-20261011-upstream-repair':'aws-public-technical-e2e-20261011-rounded-upper';
 if(alignedDeadline!==undefined)assert(deadline-now>=36000,'aligned adaptive deadline has insufficient remaining time');
 if(shortRuntimeWindow){assert.equal(deadline-windowPrediction.windowStart,3600);assert(deadline-now>=3000,'runtime window has insufficient remaining time');}
 const effectiveRateId=qualifiedPacket?researchFastPathQualifiedRateIdV2:validatorRuntimeRecovery?'aws-public-technical-e2e-20261106-validator-runtime':validatorBindingRecovery?'aws-public-technical-e2e-20261106-validator-binding':validatorIamRecovery?'aws-public-technical-e2e-20261106-validator-iam':observerRaceRecovery?'aws-public-technical-e2e-20261105-observer-race':finalizerRoleRecovery?'aws-public-technical-e2e-20261105-finalizer-role':finalizerIamRecovery?'aws-public-technical-e2e-20261105-finalizer-iam':workerIamRecovery?'aws-public-technical-e2e-20261105-worker-iam':resilientPilot?'aws-public-technical-e2e-20261103-pilot':recoveryV6?'aws-public-technical-e2e-20261012-log-options':rateId;
 const routing=(alignedDeadline!==undefined||routingWindowRenewal)?(()=>{
  const binding=JSON.parse(existingRouting.canonical.S);binding.launch.deadline=deadline;
  if(routingWindowRenewal){binding.launch.rateExpiry=rateExpiry;binding.launch.observerPlan.rateValidUntil=rateExpiry;binding.dispatcher.observer.observerPlan.rateValidUntil=rateExpiry;}
  const canonical=JSON.stringify(binding),digest=hash(binding);
  return{profile:structuredClone(profile),binding,item:{pk:existingRouting.pk.S,sk:existingRouting.sk.S,version:existingRouting.version.S,state:existingRouting.state.S,profile_hash:existingRouting.profile_hash.S,canonical,digest}};
 })():planResearchFastPathRouting(old.routingRenewal.profile,old.routingRenewal.after,profile,versions,{now,deadline,rateExpiry,rateId:effectiveRateId},resilientPilot);
 assert.equal(routing.profile.campaignId,campaign,'routing profile campaign mismatch');
 assert.equal(routing.profile.configurationHash,launch.configurationHash,'routing/launch-plan configuration mismatch');
 assert.equal(routing.binding.launch.campaignId,campaign,'routing launch campaign mismatch');
 assert.equal(routing.binding.launch.configurationHash,launch.configurationHash,'routing launch configuration mismatch');
 if(alignedDeadline!==undefined){
  assert.equal(routing.item.digest,'sha256:002a7b9bd13c0f778349a7bdc2d49ebf6a686e3efd9a4eea4bbba63895e7e2fa','aligned routing digest differs from approval');
  const before=JSON.parse(existingRouting.canonical.S),after=structuredClone(routing.binding);before.launch.deadline=after.launch.deadline;
  assert.deepEqual(before,after,'routing alignment changes fields outside launch.deadline');
 }
 if(routingWindowRenewal){
  const before=JSON.parse(existingRouting.canonical.S),after=structuredClone(routing.binding);
  before.launch.deadline=after.launch.deadline;before.launch.rateExpiry=after.launch.rateExpiry;
  before.launch.observerPlan.rateValidUntil=after.launch.observerPlan.rateValidUntil;
  before.dispatcher.observer.observerPlan.rateValidUntil=after.dispatcher.observer.observerPlan.rateValidUntil;
  assert.deepEqual(before,after,'runtime-window renewal changes fields outside approved deadline/rate-expiry paths');
 }
 assertResearchFastPathRuntimeIam(execution,scientificUpstreamPoliciesV2(profile,routing.binding,launch));
 const functionArns=[profile.validator.functionArn,profile.completion.finalizerArn,versions.controller,versions.observer,versions.dispatcher],functions=functionArns.map((arn:string)=>{const response=cli(['lambda','get-function','--function-name',arn]),f=response.Configuration;assert.equal(f.FunctionArn,arn);assert.equal(f.State,'Active');const concurrency=cli(['lambda','get-function-concurrency','--function-name',f.FunctionName]);assert.equal(concurrency.ReservedConcurrentExecutions,1);return select(f,fnFields);});
 const workflowArns=[profile.completion.companionVersionArn,versions.observerWorkflow,versions.launchWorkflow,`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-scientific-v2`],workflows=workflowArns.map(arn=>{const w=cli(['stepfunctions','describe-state-machine','--state-machine-arn',arn]);assert.equal(w.status,'ACTIVE');return select(w,wfFields);});
 const deployment={schema:'14B.operator-deployment.1',functions,templates:{ExecutionPlane:hash(execution),ControlPlane:hash(control)},workflows};
 const budget=structuredClone(old.operator.plan.budget);budget.rates={...budget.rates,id:effectiveRateId,validUntilEpochSeconds:rateExpiry};
 if(resilientPilot)budget.envelope={...budget.envelope,stages:Object.fromEntries(scientificStagesV2.map(stage=>[stage,{imageDigest:launch.stages[stage].imageDigest,taskDeadlineSeconds:120}]))};
 budget.validator={...budget.validator,functionArn:profile.validator.functionArn,codeHash:profile.validator.codeHash,scopeHash:profile.scopeHash,rateId:effectiveRateId,rateValidUntil:rateExpiry,finalizer:{...budget.validator.finalizer,functionArn:profile.completion.finalizerArn}};
 if(resilientPilot)budget.validator.finalizer.workerWindowSeconds=210;
 budget.launch={...budget.launch,campaignId:campaign,configurationHash:profile.configurationHash,controllerArn:versions.controller,workflowArn:versions.launchWorkflow,plan:profile.plan,deadline,rateExpiry,rateId:effectiveRateId,otherServicesMicroUsd:419000,observerPlan:{...budget.launch.observerPlan,rateId:effectiveRateId,rateValidUntil:rateExpiry,functionArn:versions.observer,workflowVersionArn:versions.observerWorkflow}};
 assert.equal(budget.launch.campaignId,campaign,'workflow input campaign mismatch');
 assert.equal(budget.launch.configurationHash,launch.configurationHash,'workflow input/launch-plan configuration mismatch');
 const validatorPolicies=execution.Resources.ScientificV2ValidatorRole.Properties.Policies;
 assert(Array.isArray(validatorPolicies)&&validatorPolicies.length===1&&validatorPolicies[0].PolicyName==='ReadOnlyScientificValidation');
 assertValidatorConfigurationChainV2({account,campaignId:campaign,configurationHash:profile.configurationHash,
  validatorRuntimeIam:validatorPolicies[0].PolicyDocument,launchPlan:launch,routingProfile:routing.profile,
  routingLaunch:routing.binding.launch,workflowInput:budget.launch});
 budget.observerAvailableMicroUsd=160000;budget.remainingServicesMicroUsd=559000;
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:campaign,budget,reviewedCostEvidenceHash:'sha256:'+'0'.repeat(64),reviewedDeploymentEvidenceHash:hash(deployment)};
 const pilotCostEstimate=resilientPilot?(()=>{const raw=parse(join(root,'configs/pilot/cost-estimate-draft-v1.json'));return{schemaVersion:raw.schema_version,pilotReserveMicroUsd:raw.pilot_reservation_micro_usd,maximumMicroUsd:raw.maximum_micro_usd,existingEcrMonthlyMicroUsd:raw.existing_ecr_monthly_micro_usd,arithmeticFits:raw.arithmetic_fits,invoiceCeilingGuaranteed:raw.invoice_ceiling_guaranteed,launchAuthorized:raw.launch_authorized,unresolved:raw.unresolved};})():undefined;
 const cost={...(resilientPilot?pilotRunCostV1(budget,pilotCostEstimate,now):scientificRunCostV2(budget,now)),
  ...(cycleCostReview?{cycleCostReview}:{})};plan.reviewedCostEvidenceHash=hash(cost);const reviewed=inspectScientificOperatorPlanV2(plan,now);
 if(resilientPilot){assert(reviewed.budget.campaignReservedMicroUsd>=465090);assert(reviewed.budget.campaignReservedMicroUsd+167000<=999440);}
 else{assert.equal(reviewed.budget.campaignReservedMicroUsd,832440);assert.equal(reviewed.budget.campaignReservedMicroUsd+167000,999440);}
 const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z'),directory=join(root,'artifacts/step14b',`research-fast-path-step5-continuation-${stamp}`);mkdirSync(directory,{recursive:false});
 const packet={schema:'14B.operator-packet.1',plan,planHash:reviewed.planHash,launch,cost,deployment,...(pilotCostEstimate?{pilotCostEstimate}: {})};
 const packetFileHash=save(join(directory,'packet.redacted.json'),packet),routingFileHash=save(join(directory,'routing.redacted.json'),routing);
 const authority={schemaVersion:'research-fast-path.step5-continuation-authority.1',campaign,materializedAt:now,deploymentCompletionHash,runtimeIamCompletionHash:(recoveryV5||recoveryV6||resilientPilot)?undefined:completionContentHash,runtimeIamTemplateHash:hash(execution),serviceWindow:{issuedAt:shortRuntimeWindow?windowPrediction.windowStart:now,deadline,rateExpiry,windowSeconds:shortRuntimeWindow?3600:57600,minimumStartRemainingSeconds:shortRuntimeWindow?3000:(qualifiedPacket||workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?36000:7200,minimumBeforeEachWriteSeconds:shortRuntimeWindow?300:(qualifiedPacket||workerIamRecovery||finalizerIamRecovery||finalizerRoleRecovery||observerRaceRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?1800:(recoveryV5||resilientPilot)?300:1800},routingItemHash:hash(routing.item),operatorPlanHash:reviewed.planHash,packetFileHash,routingFileHash,postRegistrationReservationMicroUsd:qualifiedPacket?.context.limits.adaptiveChildMicroUsd??0,...(runtimeWindowRenewal?{fundedWindowRecovery:true,completedOperatorPrefix:['register','fund-validator-observer','fund-launch'],existingFundedRowsHash:hash(existingFundedRows)}:{}),limits:{routingWrites:1,operatorMutationCalls:runtimeWindowRenewal?1:4,workflowStarts:1,automaticRetries:false}};
 const authorityHash=save(join(directory,'authority.json'),authority),preflightHash=save(join(directory,'preflight.redacted.json'),{observedAt:now,callerArn:caller.Arn,stackState,executionTemplateHash:hash(execution),controlTemplateHash:hash(control),workloadIdle:true,targetIdentityAbsent:true,budgets:budgets.map((b:any)=>({name:b.BudgetName,limit:b.BudgetLimit,actual:b.CalculatedSpend.ActualSpend})),functionArns,workflowArns});
 console.log(JSON.stringify({status:'PASS_STEP5_CONTINUATION_MATERIALIZED',directory:relative(root,directory).replaceAll('\\','/'),authorityHash,preflightHash,packetFileHash,routingFileHash,operatorPlanHash:reviewed.planHash,deadline},null,2));
}
main().catch((e:any)=>{console.error(String(e?.stderr?.toString()??e?.stack??e).replaceAll(account,'<ACCOUNT_ID>').slice(0,12000));process.exitCode=1;});
