/** Unified operator. Default/dry-run is LOCAL ONLY. execute requires an explicit
 * exact-plan hash and a passed live gate. No deploy, IAM change, direct RunTask,
 * retry, deletion, journal reset, auto-ack or automatic fault injection. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdirSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {SFNClient,DescribeExecutionCommand} from '@aws-sdk/client-sfn';
import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import {ScientificCampaignStoreV2} from '../lib/scientific-campaign-store-v2.js';
import {scientificOperatorMutationsV2} from '../lib/scientific-operator-mutations-v2.js';
import {scientificOperatorVerificationV2} from '../lib/scientific-operator-verification-v2.js';
import {scientificOperatorPreflightV2} from '../lib/scientific-operator-preflight-v2.js';
import {ScientificOperatorFileJournalV2} from './support/scientific-operator-journal-v2.js';
import {reconcileScientificOperatorV2} from '../lib/scientific-operator-reconciliation-v2.js';
import {executeScientificOperatorSequenceV2,inspectScientificOperatorPlanV2,identifyScientificOperatorPlanV2,scientificOperatorPlanMinimumRemainingV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {pilotRunCostV1,pilotRunCostV2} from '../lib/pilot-run-cost.js';
import {reviewPilotOperatorPacketV2} from '../lib/pilot-operator-packet.js';
import {assertPilotReadinessPinsV2,assertPilotTaskDefinitionV2,inspectPilotLiveBindingsV2} from '../lib/scientific-pilot-live-qualification-v2.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {scientificOperatorFunctionFieldsV2,scientificOperatorWorkflowFieldsV2} from '../lib/scientific-pilot-receipt-packet-v2.js';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
import {parseStageManifestV2} from '../lib/scientific-stage-inputs-v2.js';
import {assertScientificVersionStartPoliciesV2} from '../lib/scientific-start-policy-v2.js';
import {assertActiveParentAdaptiveBindingsV2,assertActiveParentVerificationThrottleRetryV2,assertAdaptiveControllerCompletionBindingV2} from '../lib/scientific-active-parent-rebind-v2.js';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
import {scientificLaunchWorkflowV2} from '../lib/scientific-launch-workflow-v2.js';
import {scientificObserverWorkflowV2} from '../lib/scientific-observer-workflow-v2.js';
import {reviewAdaptiveTransportBindings,reviewTechnicalE2eWorkflowCalls} from '../lib/technical-e2e-workflow-bindings.js';
import {parseScientificUpstreamBindingV2,parseScientificUpstreamProfileV2} from '../lib/scientific-upstream-registry-v2.js';
import {assertScientificResultReadAccessV2} from '../lib/scientific-operator-result-access-v2.js';
import {inspectScientificTerminalTaskReadV2,allowDelayedTerminalTaskReadV2} from '../lib/scientific-terminal-task-read-v2.js';
import {parseAdaptiveLaunchInlineCapsule} from '../lib/adaptive-launch-host.js';
import {adaptiveLaunchSelf,bindAdaptiveLaunchCapsule} from '../lib/adaptive-launch-capsule.js';
import {verifyAdaptiveLaunchEvidence} from '../lib/adaptive-launch-evidence.js';
import {assertAdaptiveParentRegistrationBinding} from '../lib/research-fast-path-adaptive-parent-binding.js';
import {preflightAdaptiveControllerIam} from './support/adaptive-controller-iam-preflight.js';
import {inspectAdaptiveOperatorTerminal} from './support/adaptive-operator-terminal.js';

const root=resolve(__dirname,'../..'),clock=()=>Math.floor(Date.now()/1000);
const [mode='help',account='',argument='',approval='']=process.argv.slice(2);
const base=join(root,'artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985');
const oldInventory=join(root,'artifacts/step14b/launch-r1-inventory-cf09632b-83aa-418b-9565-467579dca7f2');
let directory='',operation='local';
const scrub=(x:unknown)=>JSON.stringify(x,null,2).replaceAll(account,'<ACCOUNT_ID>');
const readFile=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(x:unknown)=>contentHash(Buffer.from(JSON.stringify(x)));
const save=(name:string,x:unknown)=>writeFileSync(join(directory,name),scrub(x),{flag:'wx'});
function cli(args:string[],env=process.env,profile=true){
 operation=args.slice(0,2).join(':');
 const out=execFileSync('aws',[...args,...(profile?['--profile','adaptive-rho-deploy']:[]),'--region','us-east-1','--output','json','--no-cli-pager'],
  {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe'],env:{...env,AWS_MAX_ATTEMPTS:'1'}});
 return JSON.parse(out);
}
const read=async(args:string[])=>cli(args);
const fnFields=scientificOperatorFunctionFieldsV2;
const select=(o:any,keys:readonly string[])=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
function build(){
 throw Error('Historical builder is disabled: its campaign is cancelled/consumed and template evidence predates IAM repair. Prepare a new campaign with verified publication/deployment receipts; a new execution name is not a retry authorization.');
 /* Historical implementation retained for evidence; never reachable.
 const c=readFile(join(base,'candidate-budget.redacted.json'));
 const launch=readFile(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'));
 parseLaunchPlanV2(Buffer.from(JSON.stringify(launch)));
 const budget={envelope:c.envelope,rates:c.rates,validator:c.validator,launch:c.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000};
 const cost=scientificRunCostV2(budget,clock());
 const functions:any[]=[];
 for(const kind of ['controller','dispatcher'])functions.push(select(readFile(join(base,kind+'-r3-config.json')),fnFields));
 for(const kind of ['observer','validator','finalizer'])functions.push(select(readFile(join(oldInventory,kind+'-function.redacted.json')).Configuration,fnFields));
 const deployment={schema:'14B.operator-deployment.1',functions,
  templates:Object.fromEntries(['ExecutionPlane','ControlPlane'].map(p=>[p,hash(readFile(join(base,p+'.redacted.json')))])),
  workflows:[readFile(join(base,'launch-r3-config.json')),readFile(join(base,'parent-r3-config-fd6473de-b3d2-48c1-9935-1e6b48d3e372.json'))].map(x=>select(x,['stateMachineArn','definition','roleArn','type','loggingConfiguration','tracingConfiguration']))};
 const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:'scientific-v2-'+randomUUID().replaceAll('-',''),budget,
  reviewedCostEvidenceHash:hash(cost),reviewedDeploymentEvidenceHash:hash(deployment)};
 const reviewed=inspectScientificOperatorPlanV2(plan,clock());
 directory=join(root,'artifacts/step14b/operator-'+randomUUID());mkdirSync(directory);
 save('packet.redacted.json',{schema:'14B.operator-packet.1',plan,planHash:reviewed.planHash,launch,cost,deployment});
 console.log(scrub({directory:relative(root,directory),planHash:reviewed.planHash,cost,requiresSeparateRunApproval:true}));
 */
}
function load(){
 directory=resolve(root,argument);const rel=relative(join(root,'artifacts/step14b'),directory);
 assert(rel&&!rel.startsWith('..')&&!rel.includes(':'));
 const p=readFile(join(directory,'packet.redacted.json'));
 if(p.schema==='14B.operator-packet.2'){
  const terminalRead=['status','reconcile'].includes(mode);
  // An expired deadline is retained for terminal verification. Only live write
  // and preflight modes re-evaluate the active runtime and funding window.
  const reviewAt=terminalRead?Math.min(clock(),p.plan.budget.launch.deadline-scientificOperatorPlanMinimumRemainingV2(p.plan)):clock();
  const reviewed=reviewPilotOperatorPacketV2(p,account,reviewAt);
  if(mode!=='dry-run')assertPilotReadinessPinsV2(reviewed.deployment.pilotReadiness,account);
  return reviewed;
 }
 assert.equal(p.schema,'14B.operator-packet.1');
 assert.equal(p.plan.budget.launch.controllerArn.split(':')[4],account);
 const readback=['status','reconcile'].includes(mode);
 const r=readback?identifyScientificOperatorPlanV2(p.plan):inspectScientificOperatorPlanV2(p.plan,clock());assert.equal(p.planHash,r.planHash);
 assert.equal(hash(p.cost),p.plan.reviewedCostEvidenceHash);
 if(!readback)assert.deepEqual(p.cost,reviewCost(p,clock()));
 assert.equal(hash(p.deployment),p.plan.reviewedDeploymentEvidenceHash);
 const launch=parseLaunchPlanV2(Buffer.from(JSON.stringify(p.launch)));
 assert.equal(launch.campaignId,p.plan.budget.launch.campaignId);assert.equal(launch.configurationHash,p.plan.budget.launch.configurationHash);
 return p;
}
function reviewCost(packet:any,now:number,budget:ScientificOperatorPlanV2['budget']=packet.plan.budget){
 if(packet.cost?.schema==='pilot-run-cost.2'){
  const q=packet.commissioning;
  return pilotRunCostV2(budget,q.input,q.frozenQuote,q.profileHash,now);
 }
 const estimate=packet.cost?.schema==='pilot-run-cost.1'
  ?pilotRunCostV1(budget,packet.pilotCostEstimate,now):scientificRunCostV2(budget,now);
 return {...estimate,...(packet.cost.cycleCostReview?{cycleCostReview:packet.cost.cycleCostReview}:{})};
}
function services(){
 // Process-only short-lived credentials; never written, printed or included in
 // an evidence object. Explicit approved profile, not ambient AWS credentials.
 const credentials=async()=>{const c=cli(['configure','export-credentials','--format','process']);
  assert(c.AccessKeyId&&c.SecretAccessKey&&c.SessionToken);return {accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken,expiration:new Date(c.Expiration)};};
  const options={region:'us-east-1',maxAttempts:1,credentials,requestHandler:{connectionTimeout:2000,requestTimeout:15000}};
  // Mutating DynamoDB/Step Functions clients remain single-attempt. Exact,
  // version-pinned S3 reads used only by preflight/result verification get one
  // bounded SDK retry so a transient TLS/socket close cannot consume a JIT
  // execution window. VersionId, length and content checks remain unchanged.
  const s3Options={region:'us-east-1',maxAttempts:2,credentials,requestHandler:{connectionTimeout:5000,requestTimeout:30000}};
  const raw=new DynamoDBClient(options),ddb=DynamoDBDocumentClient.from(raw),sfn=new SFNClient(options),s3=new S3Client(s3Options);
 return {ddb,sfn,s3,close(){raw.destroy();sfn.destroy();s3.destroy();}};
}
async function readObject(s3:S3Client,key:string,version:string,cap:number){
 operation='s3:GetObjectVersion '+key;
 const r=await s3.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,Key:key,VersionId:version,ExpectedBucketOwner:account}));
 assert.equal(r.VersionId,version);assert(r.Body&&r.ContentLength!==undefined&&r.ContentLength<=cap);
 const chunks:Buffer[]=[];let n=0;const stream=r.Body as AsyncIterable<Uint8Array>&{destroy?:()=>void};
 try{for await(const b of stream){n+=b.length;assert(n<=cap);chunks.push(Buffer.from(b));}}finally{stream.destroy?.();}
 assert.equal(n,r.ContentLength);return Buffer.concat(chunks);
}
const adaptiveHostArn=(account:string,role:string,version:string)=>
 `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-${role}:${version}`;
function deploymentInspector(packet:any,s3:S3Client){
 let checked=0;
 return async(plan:ScientificOperatorPlanV2)=>{
  assert.equal(hash(packet.deployment),plan.reviewedDeploymentEvidenceHash);
  if(packet.schema!=='14B.operator-packet.2'&&checked&&clock()-checked<180)return;
  // The already authenticated deployment profile is the reviewed read
  // identity. Avoid a nested short-lived CDK session for read-only template
  // inspection; it added expiry/parsing failure modes without narrowing the
  // resource scope enforced by the exact stack names below.
  let parentInvokePolicy: {PolicyName:string;PolicyDocument:unknown}|undefined;
  const pilot=packet.schema==='14B.operator-packet.2',templates:Record<string,any>={};
  for(const [plane,want]of Object.entries(packet.deployment.templates).sort(([a],[b])=>a.localeCompare(b))){
   const name='AdaptiveRhoPlatform-dev-'+plane;
   const state=await read(['cloudformation','describe-stacks','--stack-name',name]);assert.equal(state.Stacks[0].StackStatus,'UPDATE_COMPLETE');
   const t=(await read(['cloudformation','get-template','--stack-name',name,'--template-stage','Original'])).TemplateBody;
   const template=typeof t==='string'?JSON.parse(t):t;
   assert.equal(hash(template),want,'deployed template drift');
   if(pilot){templates[plane]=template;continue;}
   if(plane==='ControlPlane')parentInvokePolicy=template.Resources?.ScientificV2RoleDefaultPolicy9858D04E?.Properties;
   if(plane==='ExecutionPlane'){
    const vars=template.Resources?.ScientificV2DispatcherFunction?.Properties?.Environment?.Variables??{};
    if(vars.SCIENTIFIC_DISPATCHER_PINS&&vars.SCIENTIFIC_LAUNCH_PINS)assertScientificVersionStartPoliciesV2(template);
    else{
     assert.equal(typeof vars.SCIENTIFIC_UPSTREAM_PROFILE,'string','sealed scientific upstream profile missing');
     assert.equal(contentHash(Buffer.from(vars.SCIENTIFIC_UPSTREAM_PROFILE)),vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH,'scientific upstream profile hash mismatch');
     const profile=JSON.parse(vars.SCIENTIFIC_UPSTREAM_PROFILE);
     assert.equal(profile.campaignId,plan.budget.launch.campaignId,'scientific upstream campaign mismatch');
     assert.equal(profile.configurationHash,plan.budget.launch.configurationHash,'scientific upstream configuration mismatch');
    }
    const launchVariables=template.Resources?.AdaptiveLaunchFunction?.Properties?.Environment?.Variables??{};
    assert.deepEqual(Object.keys(launchVariables),['ADAPTIVE_RHO_LAUNCH_CAPSULE'],'adaptive launch must use only the inline capsule binding');
    const capsuleBytes=parseAdaptiveLaunchInlineCapsule(launchVariables.ADAPTIVE_RHO_LAUNCH_CAPSULE),campaign=plan.budget.launch.campaignId,
     campaignDirectory=join(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${campaign}`),
     capsuleHash=contentHash(capsuleBytes),capsuleCandidates=readdirSync(campaignDirectory,{withFileTypes:true})
      .filter(entry=>entry.isDirectory()&&entry.name.startsWith('adaptive-launch'))
      .map(entry=>join(campaignDirectory,entry.name))
      .filter(candidate=>existsSync(join(candidate,'capsule.raw.json'))&&existsSync(join(candidate,'capsule-ack.json')))
      .map(candidate=>({candidate,raw:readFileSync(join(candidate,'capsule.raw.json')),ack:readFile(join(candidate,'capsule-ack.json'))}))
      .filter(source=>source.ack.sha256===capsuleHash&&source.ack.bytes===capsuleBytes.byteLength&&source.raw.equals(capsuleBytes));
    assert.equal(capsuleCandidates.length,1,'inline capsule must resolve to exactly one immutable published source');
    const capsuleDirectory=capsuleCandidates[0].candidate,capsuleRaw=capsuleCandidates[0].raw,capsuleAck=capsuleCandidates[0].ack;
    assert(capsuleBytes.equals(capsuleRaw),'inline capsule bytes differ from the immutable published source');
    assert.equal(capsuleBytes.byteLength,capsuleAck.bytes,'inline capsule byte size mismatch');
    assert.equal(contentHash(capsuleBytes),capsuleAck.sha256,'inline capsule hash mismatch');
    assert.equal(capsuleAck.key,`adaptive-launch/${campaign}/${capsuleAck.sha256.slice(7)}.json`,'inline capsule source campaign mismatch');
    assert.equal(typeof capsuleAck.versionId,'string','inline capsule source VersionId missing');
    assert(capsuleAck.versionId.length>0&&capsuleAck.versionId!=='null','inline capsule source VersionId invalid');
    const capsule=JSON.parse(capsuleBytes.toString('utf8'));
    assert.equal(JSON.stringify(capsule),capsuleBytes.toString('utf8'),'adaptive launch capsule is not canonical');
    assert.equal(capsule.schemaVersion,'14B.adaptive-launch-capsule.2');
    const envelope=JSON.parse(capsule.envelope);
    assert.equal(envelope.invokerArn,adaptiveLaunchSelf);
    assert.equal(envelope.profile?.parentCampaign,campaign,'adaptive launch parent campaign mismatch');
    assert.equal(envelope.profile?.adaptiveCampaign,campaign.slice(3),'adaptive launch child campaign mismatch');
    assert.equal(envelope.configurationHash,plan.budget.launch.configurationHash,'adaptive launch configuration mismatch');
    assert.equal(envelope.parentWorkflowExecutionArn,`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:${campaign}`,'adaptive launch parent execution mismatch');
    assert.equal(envelope.specification?.campaign,campaign.slice(3),'adaptive launch specification campaign mismatch');
    assert.equal(envelope.specification?.deadline,plan.budget.launch.deadline,'adaptive launch deadline mismatch');
    assertAdaptiveParentRegistrationBinding(plan.budget,envelope);
    const parent=packet.deployment.workflows.find((workflow:any)=>workflow.stateMachineArn.endsWith(':stateMachine:adaptive-rho-dev-scientific-v2'));
    assert(parent,'parent definition is absent');
    const launchArn=JSON.parse(parent.definition).States.DispatchExecution.Parameters.FunctionName;
    const installedLaunch=await read(['lambda','get-function','--function-name',launchArn,'--query','{Configuration:Configuration,ResolvedImageUri:Code.ResolvedImageUri}']);
    assert.equal(installedLaunch.Configuration.FunctionArn,launchArn);
    assert.equal(installedLaunch.Configuration.Environment?.Variables?.ADAPTIVE_RHO_LAUNCH_CAPSULE,launchVariables.ADAPTIVE_RHO_LAUNCH_CAPSULE);
    assert.equal(installedLaunch.ResolvedImageUri,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${envelope.producerImageDigest}`);
    const bound=bindAdaptiveLaunchCapsule(capsuleBytes.toString('utf8'),{invokedFunctionArn:launchArn,functionVersion:installedLaunch.Configuration.Version});
    const financial=JSON.parse(bound.financialEvidence),service=JSON.parse(bound.serviceReview);
    assert.deepEqual(financial.cycleReview,packet.cost.cycleCostReview,'operator and deployed launch budget reviews differ');
    verifyAdaptiveLaunchEvidence(bound.envelope,bound.financialEvidence,bound.serviceReview,
     {hostCodeHash:service.hostCodeHash,hostRuntimeManifestHash:service.hostRuntimeManifestHash},plan.budget.launch.deadline-1);
    assert(parentInvokePolicy,'parent invoke policy projection missing');
    const completionArn=bound.envelope.completionFunctionArn;
    const dispatcher=packet.deployment.functions.find((fn:any)=>
     fn.FunctionArn.includes(':function:adaptive-rho-dev-scientific-dispatcher:'))?.FunctionArn;
    assert.equal(typeof dispatcher,'string','campaign dispatcher is absent');
    const pins={dispatcher,launch:launchArn,completion:completionArn};
    assertActiveParentAdaptiveBindingsV2(JSON.parse(parent.definition),parentInvokePolicy.PolicyDocument,pins);
    const [liveParent,livePolicy,controller,completion]=await Promise.all([
     read(['stepfunctions','describe-state-machine','--state-machine-arn',parent.stateMachineArn]),
     read(['iam','get-role-policy','--role-name',parent.roleArn.split('/').at(-1),'--policy-name',parentInvokePolicy.PolicyName]),
     read(['stepfunctions','describe-state-machine','--state-machine-arn',bound.envelope.controllerWorkflowArn]),
     read(['lambda','get-function','--function-name',completionArn,'--query','{Configuration:Configuration,ResolvedImageUri:Code.ResolvedImageUri,Concurrency:Concurrency}']),
    ]);
    assert.equal(liveParent.roleArn,parent.roleArn,'parent workflow is using a different role');
    const rawPolicy=livePolicy.PolicyDocument;
    const document=typeof rawPolicy==='string'?JSON.parse(rawPolicy.startsWith('{')?rawPolicy:decodeURIComponent(rawPolicy)):rawPolicy;
    assertActiveParentAdaptiveBindingsV2(JSON.parse(liveParent.definition),document,pins);
    if(campaign.startsWith('v2-adaptive-e2e-'))assertActiveParentVerificationThrottleRetryV2(JSON.parse(liveParent.definition));
    assert.equal(controller.stateMachineArn,bound.envelope.controllerWorkflowArn,'deployed controller version differs');
    assert.equal(controller.status,'ACTIVE');
    assert.deepEqual(JSON.parse(controller.definition),template.Resources.AdaptiveControllerWorkflow.Properties.Definition);
    assertAdaptiveControllerCompletionBindingV2(JSON.parse(controller.definition),completionArn);
    assert.equal(completion.Configuration.FunctionArn,completionArn);
    assert.equal(completion.Configuration.Version,completionArn.split(':').at(-1));
    assert.equal(completion.Configuration.State,'Active');
    assert.equal(completion.Configuration.LastUpdateStatus,'Successful');
    assert(completion.Concurrency?.ReservedConcurrentExecutions!==0,'completion function disabled');
    assert.equal(completion.ResolvedImageUri,installedLaunch.ResolvedImageUri,'adaptive completion image differs from qualified host image');
    const variables=completion.Configuration.Environment?.Variables;
    assert.deepEqual(variables,template.Resources.AdaptiveCompletionFunction.Properties.Environment.Variables,'adaptive completion environment drift');
    const profile=variables.ADAPTIVE_RHO_COMPLETION_PROFILE;
    assert.equal(contentHash(Buffer.from(profile)),variables.ADAPTIVE_RHO_COMPLETION_PROFILE_HASH);
    const completionProfile=JSON.parse(profile);
    assert(completionProfile.parents.includes(campaign),'adaptive completion environment is foreign');
    assert.equal(completionProfile.runtimeInventoryHash,bound.envelope.profile.runtimeInventoryHash);
    if(campaign.startsWith('v2-adaptive-e2e-')){
    const workflowDefs=(arn:string)=>{
     const matches=packet.deployment.workflows.filter((row:any)=>row.stateMachineArn===arn);
     assert.equal(matches.length,1,'qualified workflow receipt missing or ambiguous');
     return JSON.parse(matches[0].definition);
    };
    const grants=plan.budget, scientific=grants.launch;
    const upstream=parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
    assert.deepEqual(upstream.plan,scientific.plan);
    assert.equal(upstream.scopeHash,grants.validator.scopeHash);
    assert.deepEqual(upstream.validator,{functionArn:grants.validator.functionArn,codeHash:grants.validator.codeHash});
    assert.equal(upstream.completion.finalizerArn,grants.validator.finalizer.functionArn);
    const route=readFile(join(directory,'routing.redacted.json'));
    assert.deepEqual(route.profile,upstream,'proposed routing profile differs from deployed host');
    const routeBinding=parseScientificUpstreamBindingV2(upstream,JSON.stringify(route.binding));
    assert.equal(routeBinding.dispatcher.dispatcherArn,dispatcher);
    assert.deepEqual(routeBinding.launch,scientific,'proposed routing differs from launch grant');
    const resources=template.Resources;
    for(const name of ['Dispatcher','Observer','Controller']){
     const host=resources['ScientificV2'+name+'Function'].Properties.Environment.Variables;
     assert.equal(host.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE,'scientific upstream host profiles differ');
     assert.equal(host.SCIENTIFIC_UPSTREAM_PROFILE_HASH,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
    }
    const finalizer=JSON.parse(resources.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS);
    assert.deepEqual(finalizer,{campaignId:campaign,configurationHash:scientific.configurationHash,
     pin:upstream.validator,scopeHash:upstream.scopeHash},'finalizer validator binding differs from upstream profile');
    const profilePins=bound.envelope.profile;
    const hosts={completion:completionArn,controller:adaptiveHostArn(account,'controller',profilePins.controller.functionVersion),
     gateway:adaptiveHostArn(account,'gateway',profilePins.gateway.functionVersion),watchdog:adaptiveHostArn(account,'watchdog',profilePins.watchdog.functionVersion)};
    const scientificObserver=workflowDefs(scientific.observerPlan.workflowVersionArn);
    const scientificLaunch=workflowDefs(scientific.workflowArn);
    const companion=workflowDefs(upstream.completion.companionVersionArn);
    assert.deepEqual(scientificObserver,scientificObserverWorkflowV2(scientific.observerPlan.functionArn),'observer definition differs from renderer');
    assert.deepEqual(scientificLaunch,scientificLaunchWorkflowV2(scientific.controllerArn),'scientific launch definition differs from renderer');
    assert.deepEqual(companion,finalizerCompanionDefinitionV2({campaignId:campaign,configurationHash:scientific.configurationHash,
     functionArn:grants.validator.finalizer.functionArn}),'finalizer companion definition differs from renderer');
    const calls=reviewTechnicalE2eWorkflowCalls({parent:JSON.parse(liveParent.definition),
     adaptive:JSON.parse(controller.definition),observer:scientificObserver,launch:scientificLaunch,companion},
    {gate:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-v2-gate`,
     dispatcher,launch:launchArn,completion:completionArn,scientificObserver:scientific.observerPlan.functionArn,
     scientificController:scientific.controllerArn,scientificFinalizer:grants.validator.finalizer.functionArn,
     adaptiveController:hosts.controller,maximumTicks:bound.envelope.specification.maximumTicks});
    const transport=reviewAdaptiveTransportBindings(resources,profilePins,hosts);
    for(const role of ['controller','gateway','watchdog'] as const){
     const instance=await read(['lambda','get-function','--function-name',hosts[role],
      '--query','{Configuration:Configuration,ResolvedImageUri:Code.ResolvedImageUri,Concurrency:Concurrency}']);
     const definition=resources['Adaptive'+role[0].toUpperCase()+role.slice(1)+'Function'].Properties;
     assert.equal(instance.Configuration.FunctionArn,hosts[role]);
     assert.equal(instance.Configuration.State,'Active');assert.equal(instance.Configuration.LastUpdateStatus,'Successful');
     assert(instance.Concurrency?.ReservedConcurrentExecutions!==0,'pinned adaptive host disabled');
     assert.equal(instance.ResolvedImageUri,definition.Code.ImageUri,'pinned adaptive host image drift');
     assert.deepEqual(instance.Configuration.Environment?.Variables,definition.Environment.Variables,'pinned adaptive host environment drift');
     assert.equal(instance.Configuration.MemorySize,definition.MemorySize);assert.equal(instance.Configuration.Timeout,definition.Timeout);
    }
    const [alias,url,targets,worker]=await Promise.all([
     read(['lambda','get-alias','--function-name','adaptive-rho-dev-adaptive-gateway','--name',transport.gatewayAlias]),
     read(['lambda','get-function-url-config','--function-name','adaptive-rho-dev-adaptive-gateway','--qualifier',transport.gatewayAlias]),
     read(['events','list-targets-by-rule','--rule',transport.ruleName]),
     read(['ecs','describe-task-definition','--task-definition',transport.workerTaskDefinition]),
    ]);
    assert.equal(alias.FunctionVersion,profilePins.gateway.functionVersion,'live gateway alias drift');
    assert(!Object.keys(alias.RoutingConfig?.AdditionalVersionWeights??{}).length,'gateway alias routes to more than one version');
    assert.equal(url.AuthType,'AWS_IAM');assert.equal(new URL(url.FunctionUrl).hostname,profilePins.gateway.urlDomain);
    assert.deepEqual(targets.Targets.map((target:any)=>target.Arn),[transport.watchdog],'live watchdog version drift');
    assert.equal(targets.Targets[0].RetryPolicy.MaximumRetryAttempts,0);
    const task=worker.taskDefinition;
    assert.equal(task.taskDefinitionArn,profilePins.runtime.taskDefinition);assert.equal(task.status,'ACTIVE');
    assert.equal(task.taskRoleArn,profilePins.runtime.taskRole);assert.equal(task.executionRoleArn,profilePins.runtime.executionRole);
    assert.equal(task.containerDefinitions.length,1);
    assert.equal(task.containerDefinitions[0].image,resources.AdaptiveWorkerTask.Properties.ContainerDefinitions[0].Image);
    assert.equal(task.containerDefinitions[0].environment.find((item:any)=>item.name==='ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL')?.value,url.FunctionUrl);
    save('technical-workflow-bindings-'+randomUUID()+'.json',{campaign,readOnly:true,calls,transport});
    }
    const unqualifiedCompletion=completionArn.slice(0,completionArn.lastIndexOf(':'));
    const previousVersion=Math.max(1,Number(completion.Configuration.Version)-1);
    const tests:[string,string,string][]=[
     [completionArn,'us-east-1','allowed'],
     [unqualifiedCompletion,'us-east-1','implicitDeny'],
     [unqualifiedCompletion+':unreviewed-alias','us-east-1','implicitDeny'],
     [completionArn,'us-west-2','implicitDeny'],
    ];
    if(previousVersion!==Number(completion.Configuration.Version))
     tests.push([unqualifiedCompletion+':'+previousVersion,'us-east-1','implicitDeny']);
    const parentInvokeSimulations=[];
    for(const [resource,region,expected]of tests){
     const sim=await read(['iam','simulate-custom-policy','--policy-input-list',JSON.stringify(document),
      '--action-names','lambda:InvokeFunction','--resource-arns',resource,
      '--context-entries',`ContextKeyName=aws:RequestedRegion,ContextKeyValues=${region},ContextKeyType=string`]);
     assert.equal(sim.EvaluationResults.length,1);
     const observed=sim.EvaluationResults[0];
     assert.equal(observed.EvalResourceName,resource);
     assert.equal(observed.EvalDecision,expected,'parent completion IAM simulation mismatch');
     parentInvokeSimulations.push({resource,region,decision:observed.EvalDecision});
    }
    save('adaptive-parent-bindings-'+randomUUID()+'.json',{readOnly:true,pins,controllerWorkflowArn:controller.stateMachineArn,parentInvokeSimulations});
    const simulations=await preflightAdaptiveControllerIam(read,account,envelope.controllerWorkflowArn);
    save('adaptive-controller-iam-readiness-'+randomUUID()+'.json',{readOnly:true,workflowArn:envelope.controllerWorkflowArn,simulations});
   }
  }
  if(pilot){
   const pilotReadiness=await inspectPilotLiveBindingsV2(packet,templates.ExecutionPlane,templates.ControlPlane,read);
   save('pilot-runtime-readiness-'+randomUUID()+'.json',pilotReadiness);
  }
  for(const f of packet.deployment.functions){
   const got=await read(['lambda','get-function','--function-name',f.FunctionArn,'--query','{Configuration:Configuration,Concurrency:Concurrency}']),actual=got.Configuration;
   assert(got.Concurrency?.ReservedConcurrentExecutions!==0,'function disabled through reserved concurrency');
   assert.equal(actual.State,'Active');assert.deepEqual(select(actual,fnFields),f,'function pin drift');
  }
  for(const w of packet.deployment.workflows){const actual=await read(['stepfunctions','describe-state-machine','--state-machine-arn',w.stateMachineArn]);
   assert.equal(actual.status,'ACTIVE');assert.deepEqual(select(actual,pilot?scientificOperatorWorkflowFieldsV2:Object.keys(w)),w,'workflow pin drift');}
  for(const stage of scientificStagesV2){
   const s=packet.launch.stages[stage];
   const t=(await read(['ecs','describe-task-definition','--task-definition',s.taskDefinition])).taskDefinition;
   if(pilot)assertPilotTaskDefinitionV2(packet,stage,t);
   assert.equal(t.status,'ACTIVE');assert.equal(t.cpu,'1024');assert.equal(t.memory,'2048');
   assert.deepEqual(t.runtimePlatform,{cpuArchitecture:'X86_64',operatingSystemFamily:'LINUX'});
   assert.equal(t.containerDefinitions.length,1);assert.equal(t.containerDefinitions[0].image,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${s.imageDigest}`);
   for(const ref of s.settings){const bytes=await readObject(s3,ref.key,ref.version_id,ref.bytes);assert.equal(bytes.length,ref.bytes);assert.equal(contentHash(bytes),ref.sha256);}
  }
  const lp=plan.budget.launch.plan,bytes=await readObject(s3,lp.key,lp.version,lp.bytes);
  assert.equal(bytes.length,lp.bytes);assert.equal(contentHash(bytes),lp.sha256);assert.deepEqual(parseLaunchPlanV2(bytes),packet.launch);
  for(const digest of new Set<string>((Object.values(packet.launch.stages) as any[]).map(s=>s.imageDigest))){
   const images=(await read(['ecr','describe-images','--repository-name','adaptive-rho-dev-workers','--image-ids','imageDigest='+digest])).imageDetails;
   assert.equal(images.length,1);assert.equal(images[0].imageDigest,digest);
  }
  const provider=packet.launch.network.capacityProvider;assert.equal(provider,'FARGATE','fixed On-Demand smoke only');
  const q=await read(['service-quotas','get-service-quota','--service-code','fargate','--quota-code','L-3032A538']);assert(q.Quota.Value>=2,'insufficient On-Demand quota');
  const subnet=(await read(['ec2','describe-subnets','--subnet-ids',packet.launch.network.subnet])).Subnets;assert.equal(subnet.length,1);assert.equal(subnet[0].State,'available');assert(subnet[0].AvailableIpAddressCount>=4);
  const sg=(await read(['ec2','describe-security-groups','--group-ids',packet.launch.network.securityGroup])).SecurityGroups;assert.equal(sg.length,1);assert.equal(sg[0].VpcId,subnet[0].VpcId);
  assert(sg[0].IpPermissions.length===0,'unexpected inbound permissions');
  assert(sg[0].IpPermissionsEgress.some((x:any)=>x.IpProtocol==='tcp'&&x.FromPort<=443&&x.ToPort>=443&&x.IpRanges?.some((r:any)=>r.CidrIp==='0.0.0.0/0')),'HTTPS egress absent');
  const vpc=subnet[0].VpcId,subnetId=packet.launch.network.subnet;
  const routes=(await read(['ec2','describe-route-tables','--filters','Name=vpc-id,Values='+vpc])).RouteTables;
  const routeTable=routes.find((t:any)=>t.Associations.some((a:any)=>a.SubnetId===subnetId))??routes.find((t:any)=>t.Associations.some((a:any)=>a.Main));
  assert(routeTable,'subnet route table absent');
  const route=routeTable.Routes.find((r:any)=>r.DestinationCidrBlock==='0.0.0.0/0'&&r.State==='active'&&r.GatewayId?.startsWith('igw-'));assert(route,'active public internet route absent');
  const gateways=(await read(['ec2','describe-internet-gateways','--filters','Name=attachment.vpc-id,Values='+vpc])).InternetGateways;
  assert(gateways.some((g:any)=>g.InternetGatewayId===route.GatewayId&&g.Attachments.some((a:any)=>a.VpcId===vpc&&a.State==='available')));
  const acls=(await read(['ec2','describe-network-acls','--filters','Name=vpc-id,Values='+vpc])).NetworkAcls;
  const acl=acls.find((a:any)=>a.Associations.some((x:any)=>x.SubnetId===subnetId));assert(acl,'subnet ACL absent');
  // Current public-subnet baseline: first IPv4 rule permits all traffic in each
  // direction. A changed/custom ACL requires review, not a guessed evaluator.
  for(const egress of [false,true]){const rule=acl.Entries.filter((e:any)=>e.Egress===egress&&e.CidrBlock).sort((a:any,b:any)=>a.RuleNumber-b.RuleNumber)[0];
   assert(rule&&rule.RuleAction==='allow'&&rule.Protocol==='-1'&&rule.CidrBlock==='0.0.0.0/0','changed network ACL requires review');}
  const names=['watchdog-errors','coordinator-errors','reconciler-errors','smoke-dlq'].map(s=>'adaptive-rho-dev-execution-'+s);
  const alarms=(await read(['cloudwatch','describe-alarms','--alarm-names',...names])).MetricAlarms;
  assert.equal(alarms.length,4);assert.equal(new Set(alarms.map((a:any)=>a.AlarmName)).size,4);
  for(const a of alarms){assert(names.includes(a.AlarmName)&&a.StateValue==='OK'&&a.ActionsEnabled);}
  for(const topic of new Set<string>(alarms.flatMap((a:any)=>a.AlarmActions))){
   assert(topic.startsWith(`arn:aws:sns:us-east-1:${account}:`));
   const subs=(await read(['sns','list-subscriptions-by-topic','--topic-arn',topic])).Subscriptions;
   assert(subs.some((s:any)=>s.Protocol==='email'&&s.SubscriptionArn.startsWith('arn:aws:sns:')),'notification subscription unconfirmed');
  }
  // Exact action/resource simulations. They prove policy evaluation, NOT live
  // execution success; no call to stop/start is made here.
  const region={ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'};
  const time={ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'};
  const check=async(actions:string[],resource:string,context:any[])=>{
   const r=await read(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/AdaptiveRhoPlatformDeploymentRole`,'--action-names',...actions,'--resource-arns',resource,'--context-entries',JSON.stringify([region,time,...context])]);
   assert.equal(r.EvaluationResults.length,actions.length);
   for(const e of r.EvaluationResults)assert(e.EvalDecision==='allowed'&&!(e.MissingContextValues?.length),`operator policy simulation: ${e.EvalActionName} ${resource}: ${e.EvalDecision}; missing=${e.MissingContextValues?.join(',')??''}`);
  };
  await check(['ecs:StopTask'],`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/${'0'.repeat(32)}`,[{ContextKeyName:'ecs:cluster',ContextKeyValues:[`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`],ContextKeyType:'string'}]);
  for(const suffix of ['v2','launch','observer','finalizer-companion'])await check(['states:StopExecution'],`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-${suffix}:readiness-simulation-only`,[]);
  await check(['states:StartExecution'],`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-v2`,[]);
  for(const [prefix,actions]of [['SCIENTIFIC_CAMPAIGN',['dynamodb:GetItem','dynamodb:PutItem','dynamodb:ConditionCheckItem']],['ADMISSION',['dynamodb:GetItem','dynamodb:PutItem','dynamodb:ConditionCheckItem']],['SCIENTIFIC_VALIDATOR_GRANT',['dynamodb:GetItem','dynamodb:PutItem','dynamodb:ConditionCheckItem']],['SCIENTIFIC_OBSERVER_GRANT',['dynamodb:GetItem','dynamodb:PutItem','dynamodb:ConditionCheckItem']],['SCIENTIFIC_LAUNCH_GRANT',['dynamodb:GetItem','dynamodb:PutItem']]] as const)
   await check([...actions],`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,[{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:[prefix+'#'+plan.budget.launch.campaignId],ContextKeyType:'stringList'}]);
  await check(['dynamodb:GetItem','dynamodb:UpdateItem'],`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,[{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['MONTH#'+new Date().toISOString().slice(0,7)],ContextKeyType:'stringList'}]);
  await assertScientificResultReadAccessV2(plan,read);
  checked=clock();save('deployment-readiness-'+randomUUID()+'.json',{observedAt:checked,evidenceHash:plan.reviewedDeploymentEvidenceHash,resultVersionReadScopeVerified:true,readOnly:true});
 };
}
async function status(packet:any,clients:ReturnType<typeof services>,wait:boolean){
 const p=packet.plan as ScientificOperatorPlanV2,g=p.budget.launch,review=identifyScientificOperatorPlanV2(p);
 const store=new ScientificCampaignStoreV2(clients.ddb,'adaptive-rho-dev-control-metadata');
 let execution;
 do{
  execution=await clients.sfn.send(new DescribeExecutionCommand({executionArn:review.executionArn}));
  console.log(JSON.stringify({executionStatus:execution.status,observedAt:new Date().toISOString()}));
  if(execution.status!=='RUNNING'||!wait)break;
  assert(clock()<g.deadline,'execution exceeded campaign deadline; scoped stop required');
  await new Promise(r=>setTimeout(r,15000));
 }while(true);
 const snap=await store.inspect(g.campaignId);
 const result:any={observedAt:clock(),status:execution.status,campaign:g.campaignId,attempts:snap.state.attempts.map(a=>({id:a.id,stage:a.stage,taskArn:a.taskArn,stopped:a.stopped})),scientificResultsVerified:false};
 if(execution.status==='SUCCEEDED'){
  await store.inspectWorkflow(g.campaignId,g.configurationHash,review.executionArn);
  assert(!snap.state.cancelled);
  const parent=packet.deployment.workflows.find((workflow:any)=>workflow.stateMachineArn===review.executionArn.replace(':execution:',':stateMachine:').slice(0,-p.executionName.length-1));
  const states=parent&&JSON.parse(parent.definition).States;
  let adaptive;
  if(states?.VerifyAdaptivePair){
   const stack='AdaptiveRhoPlatform-dev-ExecutionPlane';
   const t=(await read(['cloudformation','get-template','--stack-name',stack,'--template-stage','Original'])).TemplateBody;
   const template=typeof t==='string'?JSON.parse(t):t;
   assert.equal(hash(template),packet.deployment.templates.ExecutionPlane,'terminal adaptive template drift');
   const launchArn=states.DispatchExecution.Parameters.FunctionName;
   assert.equal(typeof launchArn,'string');
   const inline=template.Resources.AdaptiveLaunchFunction.Properties.Environment.Variables.ADAPTIVE_RHO_LAUNCH_CAPSULE;
   adaptive=bindAdaptiveLaunchCapsule(parseAdaptiveLaunchInlineCapsule(inline).toString('utf8'),
    {invokedFunctionArn:launchArn,functionVersion:launchArn.split(':').at(-1)}).envelope;
   assert.equal(adaptive.parentWorkflowExecutionArn,review.executionArn);
  }
  const refs=[],payloads:{execution?:Buffer;reduction?:Buffer}={};let total=0;
  for(const stage of scientificStagesV2){const ref=await store.completed(g.campaignId,stage);assert.equal(ref.configuration_hash,g.configurationHash);
   const bytes=await readObject(clients.s3,ref.key,ref.version_id,262144);
   const adaptiveStage=stage==='execution'||stage==='reduction'?adaptive:undefined;
   const manifest=parseStageManifestV2(bytes,ref,adaptiveStage?.producerImageDigest??p.budget.envelope.stages[stage].imageDigest,refs);
   if(adaptiveStage)assert.deepEqual(manifest.files.map(file=>file.path),[stage==='execution'?'manifest.json':'result.json']);
   for(const f of manifest.files){total+=f.bytes;assert(total<=1000000000,'result download budget');
    const body=await readObject(clients.s3,f.key,f.version_id,f.bytes);assert.equal(body.byteLength,f.bytes);assert.equal(contentHash(body),f.sha256);
    if(adaptiveStage&&(stage==='execution'||stage==='reduction'))payloads[stage]=body;}
   refs.push(ref);
  }
  result.taskReadEvidence=[];
  const delayed=allowDelayedTerminalTaskReadV2(mode,execution.stopDate,Date.now());
  for(const attempt of snap.state.attempts){assert(attempt.taskArn&&attempt.stopped);
   const r=await read(['ecs','describe-tasks','--cluster','adaptive-rho-dev-execution','--tasks',attempt.taskArn]);
   result.taskReadEvidence.push(inspectScientificTerminalTaskReadV2(r,attempt.taskArn,delayed));}
  result.ecsTerminalExitCodesVerified=result.taskReadEvidence.every((r:any)=>r.terminalExitVerified);
  if(!result.ecsTerminalExitCodesVerified)result.taskEvidenceLimitation='Delayed DescribeTasks returned MISSING; current idle/ledger closure is verified separately. Historical exit-code evidence must be cited separately, not inferred from MISSING.';
  result.artifacts=refs;result.artifactBytesVerified=total;result.artifactIntegrityVerified=true;
  result.scientificSemantics='accepted by the deployed verification path; independent analysis still required';
  if(adaptive){
   assert(payloads.execution&&payloads.reduction&&execution.output);
   assert(snap.state.attempts.length<=8);
   assert.deepEqual([...new Set(snap.state.attempts.map(a=>a.stage))].sort(),['evaluation','generation','selection','training']);
   const get=async(pk:string,sk:string)=>{
    const r=(await read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',
     JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read'])).Item;
    assert(r?.version?.S&&r.canonical?.S&&r.digest?.S,`adaptive terminal row missing: ${sk}`);
    return {version:r.version.S,canonical:r.canonical.S,digest:r.digest.S};
   };
   const pk=`SCIENTIFIC_CAMPAIGN#${g.campaignId}`,ak=`ADAPTIVE_CAMPAIGN#${adaptive.profile.adaptiveCampaign}`;
   const [binding,completion,session,callback,start,ack,history,controllerRuns]=await Promise.all([
    get(pk,'ADAPTIVE_BINDING'),get(pk,'ADAPTIVE_COMPLETION'),get(ak,'SESSION'),get(pk,'CALLBACK_INTENT#execution'),
    get(pk,'ADAPTIVE_CONTROLLER_START'),get(pk,'ADAPTIVE_CONTROLLER_START_ACK'),
    read(['stepfunctions','get-execution-history','--execution-arn',review.executionArn,'--no-include-execution-data']),
    read(['stepfunctions','list-executions','--state-machine-arn',adaptive.controllerWorkflowArn.split(':').slice(0,-1).join(':'),'--max-items','50']),
   ]);
   const terminal=inspectAdaptiveOperatorTerminal({envelope:adaptive,executionArn:review.executionArn,
    configurationHash:g.configurationHash,deadline:g.deadline,output:execution.output,parentRevision:snap.revision,parentDigest:snap.digest,refs,
    payloads:{execution:payloads.execution,reduction:payloads.reduction},rows:{binding,completion,session,callback,start,ack},
    statesExited:history.events.filter((event:any)=>event.type==='TaskStateExited').map((event:any)=>event.stateExitedEventDetails.name),
    controllers:controllerRuns.executions});
   const runtime=adaptive.profile.runtime;
   const tasks=await read(['ecs','describe-tasks','--cluster',runtime.cluster,'--tasks',...terminal.tasks.map(task=>task.taskId)]);
   assert.deepEqual(tasks.failures,[]);
   assert.equal(tasks.tasks.length,terminal.tasks.length);
   const workerTasks=terminal.tasks.map(expected=>{
    const task=tasks.tasks.find((item:any)=>item.taskArn===expected.taskId);
    assert.equal(task?.lastStatus,'STOPPED');
    assert.equal(task.taskDefinitionArn,runtime.taskDefinition);
    assert(task.stoppedAt&&task.containers.length===1);
    const [container]=task.containers;
    assert.equal(container.imageDigest,runtime.imageDigest);
    assert.equal(container.lastStatus,'STOPPED');
    assert(Number.isSafeInteger(container.exitCode));
    if(expected.outcome==='completed')assert.equal(container.exitCode,0);
    return {...expected,taskDefinitionArn:task.taskDefinitionArn,exitCode:container.exitCode,stoppedAt:task.stoppedAt};
   });
   result.adaptive={...terminal,tasks:workerTasks};
   assert.deepEqual((await read(['stepfunctions','list-executions','--state-machine-arn',
    adaptive.controllerWorkflowArn.split(':').slice(0,-1).join(':'),'--status-filter','RUNNING'])).executions,[]);
  }else assert(snap.state.attempts.length<=8&&snap.state.attempts.filter(a=>a.stage==='execution').length===2);
  const capacity=await read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'EXECUTION_GLOBAL'},sk:{S:'CAPACITY'}}),'--consistent-read']);
  assert.equal(capacity.Item?.active?.N,'0','global slots not released');
  for(const s of ['RUNNING','PENDING'])assert.deepEqual((await read(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',s])).taskArns,[]);
  for(const suffix of ['v2','launch','observer','finalizer-companion'])assert.deepEqual((await read(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-${suffix}`,'--status-filter','RUNNING'])).executions,[]);
  result.safeClosureVerified=true;
  result.technicalResultsVerified=result.ecsTerminalExitCodesVerified;
  result.closureObservedAt=new Date().toISOString();result.globalActive=0;result.ecsRunning=0;result.ecsPending=0;result.scientificRunningWorkflows=0;
  result.executionTiming={start:execution.startDate?.toISOString(),stop:execution.stopDate?.toISOString()};
 }
 save('status-'+randomUUID()+'.json',result);return result;
}
async function main(){
 if(mode==='help'){console.log('scientific-operator.ts build ACCOUNT | dry-run/preflight/pilot-ledger-diagnosis/status/reconcile ACCOUNT artifacts/step14b/operator-ID | execute ACCOUNT artifacts/step14b/operator-ID APPROVED_PLAN_HASH');return;}
 assert(['build','dry-run','preflight','pilot-ledger-diagnosis','status','reconcile','execute'].includes(mode));assert.match(account,/^[0-9]{12}$/);
 if(mode==='build'){assert(!argument&&!approval);build();return;}
 const packet=load(),p=packet.plan as ScientificOperatorPlanV2;
 const reviewPlanCost=(budget:ScientificOperatorPlanV2['budget'],now:number)=>reviewCost(packet,now,budget);
 const authorityPath=join(directory,'authority.json'),authority=existsSync(authorityPath)?JSON.parse(readFileSync(authorityPath,'utf8')):undefined,
  postRegistrationReservationMicroUsd=authority?.postRegistrationReservationMicroUsd??0;
 const pilotExposure=packet.schema==='14B.operator-packet.2'?packet.deployment.pilotReadiness?.exposure:undefined;
 if(pilotExposure)assert(!authority,'guarded pilot rejects the technical authority overlay');
 if(mode==='dry-run'){assert(!approval);console.log(scrub({planHash:packet.planHash,executionName:p.executionName,cost:packet.cost,awsCalls:0,launchAuthorized:false}));return;}
 if(mode==='execute')assert.equal(approval,packet.planHash,'exact paid-run approval hash required');else assert(!approval);
 const identity=await read(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const clients=services(),signal=new AbortController().signal;
 try{
  const verify=scientificOperatorVerificationV2(clients,signal),journalPath=join(directory,'journal');
  if(mode==='preflight'||mode==='pilot-ledger-diagnosis'){
   const preflight=scientificOperatorPreflightV2(read,deploymentInspector(packet,clients.s3),verify,packet.cost,clock,reviewPlanCost,postRegistrationReservationMicroUsd,pilotExposure,mode==='pilot-ledger-diagnosis');
   const evidence=await preflight(p,'register');save((mode==='pilot-ledger-diagnosis'?'pilot-ledger-diagnosis-':'preflight-')+randomUUID()+'.json',{completedAt:new Date().toISOString(),planHash:packet.planHash,...evidence});console.log(scrub(evidence));return;
  }
  if(mode==='status'){console.log(scrub(await status(packet,clients,false)));return;}
  if(mode==='reconcile'){assert(existsSync(journalPath),'journal absent');const journal=new ScientificOperatorFileJournalV2(journalPath,p.budget.launch.campaignId,packet.planHash);
   const r=await reconcileScientificOperatorV2(p,journal,verify);save('reconciliation-'+randomUUID()+'.json',r);console.log(scrub(r));return;}
  if(!existsSync(journalPath))mkdirSync(journalPath);
  const journal=new ScientificOperatorFileJournalV2(journalPath,p.budget.launch.campaignId,packet.planHash);
  const preflight=scientificOperatorPreflightV2(read,deploymentInspector(packet,clients.s3),verify,packet.cost,clock,reviewPlanCost,postRegistrationReservationMicroUsd,pilotExposure);
   let waitedForRuntimeStart=false;
   const submitted=await executeScientificOperatorSequenceV2(p,approval,journal,{preflight:async(plan,phase)=>{
    await preflight(plan,phase);
    const waitPhase=authority?.fundedWindowRecovery?'start-parent':'register';
    if(phase===waitPhase&&!waitedForRuntimeStart&&authority?.serviceWindow){
     assert.equal(authority.serviceWindow.deadline,plan.budget.launch.deadline);
     assert.equal(authority.serviceWindow.windowSeconds,3600);
     const waitSeconds=authority.serviceWindow.issuedAt-clock();
     assert(waitSeconds<=1800,'runtime start lead exceeds bounded maximum');
     if(waitSeconds>0){console.log(scrub({status:'WAITING_FOR_EXACT_RUNTIME_WINDOW',waitSeconds,issuedAt:authority.serviceWindow.issuedAt,deadline:authority.serviceWindow.deadline}));await new Promise(resolve=>setTimeout(resolve,waitSeconds*1000));}
     if(waitSeconds>0)await preflight(plan,phase);
     assert(plan.budget.launch.deadline-clock()>=authority.serviceWindow.minimumStartRemainingSeconds,'runtime window margin exhausted before first paid mutation');
     waitedForRuntimeStart=true;
    }
    if(phase==='start-parent'&&authority?.serviceWindow)
     assert(plan.budget.launch.deadline-clock()>=authority.serviceWindow.minimumStartRemainingSeconds,
      'runtime window margin exhausted before StartExecution');
   },mutate:scientificOperatorMutationsV2(clients,signal),verify});
  save('submission-'+randomUUID()+'.json',submitted);console.log(scrub(await status(packet,clients,true)));
 }finally{clients.close();}
}
main().catch((e:any)=>{const failure={operation,message:e?.stderr?.toString()||e.stack||e.message,stopped:true};
 if(directory&&existsSync(directory))save('STOPPED-'+randomUUID()+'.json',failure);console.error(scrub(failure));process.exitCode=1;});
