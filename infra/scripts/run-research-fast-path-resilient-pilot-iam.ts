/** One-shot, durable IAM renewal authorized by the resilient continuation
 * prompt. Every mutation gets an immutable intent followed by exact readback. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',profile='adaptive-rho-deploy',region='us-east-1';
assert.match(account,/^\d{12}$/);
const workerIamRecovery=process.env.RESEARCH_FAST_PATH_WORKER_IAM_RECOVERY==='1';
const finalizerIamRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_IAM_RECOVERY==='1';
const finalizerRoleRecovery=process.env.RESEARCH_FAST_PATH_FINALIZER_ROLE_IAM_RECOVERY==='1';
const observerRaceRecovery=process.env.RESEARCH_FAST_PATH_OBSERVER_RACE_RECOVERY==='1';
const validatorIamRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_IAM_RECOVERY==='1';
const validatorBindingRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_BINDING_RECOVERY==='1';
const validatorRuntimeRecovery=process.env.RESEARCH_FAST_PATH_VALIDATOR_RUNTIME_RECOVERY==='1';
const proposalAttempt=process.env.RESEARCH_FAST_PATH_PROPOSAL_ATTEMPT??'';assert(proposalAttempt===''||/^[a-z0-9][a-z0-9-]{0,31}$/.test(proposalAttempt));
assert([workerIamRecovery,finalizerIamRecovery,finalizerRoleRecovery,observerRaceRecovery,validatorIamRecovery,validatorBindingRecovery,validatorRuntimeRecovery].filter(Boolean).length<=1,'select only one recovery mode');
const proposal=join(root,'artifacts/research-fast-path/20261009-simplified-path',(validatorRuntimeRecovery?'step5-validator-runtime-recovery-proposal-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-proposal-20261106':validatorIamRecovery?'step5-validator-iam-recovery-proposal-20261106':observerRaceRecovery?'step5-observer-race-recovery-proposal-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-proposal-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-recovery-proposal-20261105':workerIamRecovery?'step5-worker-iam-recovery-proposal-attempt3-20261105':'step5-resilient-pilot-recovery-20261103')+(proposalAttempt?`-${proposalAttempt}`:'')),
 out=join(root,'artifacts/research-fast-path/20261009-simplified-path',validatorRuntimeRecovery?'step5-validator-runtime-recovery-execution-20261106':validatorBindingRecovery?'step5-validator-binding-recovery-execution-20261106':validatorIamRecovery?'step5-validator-iam-recovery-execution-20261106':observerRaceRecovery?'step5-observer-race-iam-execution-20261105':finalizerRoleRecovery?'step5-finalizer-role-iam-recovery-execution-20261105':finalizerIamRecovery?'step5-finalizer-companion-iam-recovery-execution-20261105':workerIamRecovery?'step5-worker-iam-recovery-execution-20261105':'step5-resilient-pilot-iam-20261103');
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'] as const;
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const hydrate=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll('<ACCOUNT_ID>',account));
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const read=(name:string)=>JSON.parse(readFileSync(join(proposal,name),'utf8'));
const cli=(input:string[])=>{const raw=execFileSync('aws',[...input,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const save=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path),`durable record exists: ${name}`);const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};

const expectedManifest=(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?process.env.RESEARCH_FAST_PATH_APPROVED_MANIFEST_HASH:workerIamRecovery?'sha256:20091e7ca919ae6770938d91fdda2561730d0e6c3764deb2fee08d82fdee99d1':'sha256:6a5bb99c265288db99308af3cd82575efc5073ab7ae9949ed723f49daefd118f';
const expectedPacket=(observerRaceRecovery||finalizerIamRecovery||finalizerRoleRecovery||validatorIamRecovery||validatorBindingRecovery||validatorRuntimeRecovery)?process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH:workerIamRecovery?'sha256:fdc820baefb1ad4f83a062e2b337ab879ba3732e2e9ead00e36ab272db7fca4f':'sha256:68a749891b35049501b54f6a2d6450b7b09e65cc47d3f4c1f7700b41a5e2ff1f';
assert.match(expectedManifest??'',/^sha256:[a-f0-9]{64}$/);assert.match(expectedPacket??'',/^sha256:[a-f0-9]{64}$/);
assert.equal(sha(readFileSync(join(proposal,'manifest.json'))),expectedManifest);
assert.equal(sha(readFileSync(join(proposal,'packet.json'))),expectedPacket);
const packet=read('packet.json');assert.equal(packet.approvalId,validatorRuntimeRecovery?'RESEARCH-FAST-PATH-VALIDATOR-RUNTIME-REPAIR-AND-E2E-20261106':validatorBindingRecovery?'RESEARCH-FAST-PATH-VALIDATOR-CONFIGURATION-BINDING-REPAIR-AND-E2E-20261106':validatorIamRecovery?'RESEARCH-FAST-PATH-VALIDATOR-IAM-REPAIR-AND-E2E-20261106':observerRaceRecovery?'RESEARCH-FAST-PATH-OBSERVER-CONCURRENT-LEDGER-REPAIR-AND-E2E-20261105':finalizerRoleRecovery?'RESEARCH-FAST-PATH-FINALIZER-ROLE-IAM-REPAIR-AND-E2E-20261105':finalizerIamRecovery?'RESEARCH-FAST-PATH-FINALIZER-COMPANION-IAM-REPAIR-AND-E2E-20261105':workerIamRecovery?'RESEARCH-FAST-PATH-WORKER-IAM-REPAIR-AND-E2E-20261105':'RESEARCH-FAST-PATH-RESILIENT-PILOT-RECOVERY-20261103');
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
for(const stack of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'])assert.equal(cli(['cloudformation','describe-stacks','--stack-name',stack]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
const ecs={running:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,pending:cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns};assert.deepEqual(ecs,{running:[],pending:[]});
const workflowNames=['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion'];
for(const name of workflowNames)assert.deepEqual(cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','20']).executions,[],`active workflow: ${name}`);
for(const prefix of ['SCIENTIFIC_CAMPAIGN#','ADMISSION#','SCIENTIFIC_VALIDATOR_GRANT#','SCIENTIFIC_OBSERVER_GRANT#','SCIENTIFIC_LAUNCH_GRANT#','SCIENTIFIC_UPSTREAM_RUNTIME#']){const got=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:prefix+packet.targetCampaign},sk:{S:prefix.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE'}}),'--consistent-read']);assert.equal(got.Item,undefined,`target identity exists: ${prefix}`);}
const budgets=['AdaptiveRhoPlatform-Monthly-20USD','adaptive-rho-dev-monthly-5usd'].map(name=>cli(['budgets','describe-budget','--account-id',account,'--budget-name',name]).Budget);assert(budgets.every(row=>Number(row.CalculatedSpend.ActualSpend.Amount)<Number(row.BudgetLimit.Amount)),'AWS Budget exceeded');
const ledger=cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:'MONTH#2026-11'},sk:{S:'EXECUTION_RESERVATIONS'}}),'--consistent-read']).Item;assert(ledger,'November ledger missing');
mkdirSync(out,{recursive:false});save('preflight.redacted.json',{at:new Date().toISOString(),approvalId:packet.approvalId,identity:{role:'AdaptiveRhoPlatformDeploymentRole'},ecs,workflowsRunning:0,targetIdentity:'ABSENT',budgets,ledger,awsWrites:0});
let writes=0;
for(const name of names){
 const arn=`arn:aws:iam::${account}:policy/${name}`,before=hydrate(read(`${name}.before.redacted.json`)),after=hydrate(read(`${name}.after.redacted.json`));
 const meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,current=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;
 assert.deepEqual(current,before,`${name} default document drift`);const versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;
 assert(versions.length>=1&&versions.length<=5);let deletedVersionId:string|undefined;
 if(versions.length===5){const candidates=versions.filter((row:any)=>!row.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate));assert(candidates.length>0);
  deletedVersionId=String(candidates[0].VersionId);const intentHash=save(`${name}.delete.intent.json`,{operation:'DeletePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:deletedVersionId,requestHash:sha(Buffer.from(JSON.stringify({arn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:deletedVersionId}))),at:new Date().toISOString()});
  cli(['iam','delete-policy-version','--policy-arn',arn,'--version-id',deletedVersionId]);writes++;assert(writes<=8);
  const remaining=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;assert(!remaining.some((row:any)=>row.VersionId===deletedVersionId));save(`${name}.delete.ack.json`,{operation:'DeletePolicyVersion',versionId:deletedVersionId,intentHash,exactReadback:true,awsWrites:writes,at:new Date().toISOString()});
 }
 const afterHash=packet.policyArtifacts[name].afterSha256,intentHash=save(`${name}.create.intent.json`,{operation:'CreatePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,beforeDefaultVersionId:meta.DefaultVersionId,afterDocumentSha256:afterHash,setAsDefault:true,at:new Date().toISOString()});
 const created=cli(['iam','create-policy-version','--policy-arn',arn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;writes++;assert(writes<=8);assert.equal(created.IsDefaultVersion,true);
 const readMeta=cli(['iam','get-policy','--policy-arn',arn]).Policy,readDocument=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',created.VersionId]).PolicyVersion.Document;
 assert.equal(readMeta.DefaultVersionId,created.VersionId);assert.deepEqual(readDocument,after,`${name} exact readback mismatch`);
 save(`${name}.create.ack.json`,{operation:'CreatePolicyVersion',versionId:created.VersionId,deletedVersionId,intentHash,afterDocumentSha256:afterHash,exactReadback:true,awsWrites:writes,at:new Date().toISOString()});
}
const completionHash=save('completion.json',{schemaVersion:'research-fast-path.resilient-pilot-iam-completion.1',approvalId:packet.approvalId,campaignId:packet.targetCampaign,policies:names,exactReadback:true,awsWrites:writes,at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS',completionHash,awsWrites:writes,policies:names},null,2));
