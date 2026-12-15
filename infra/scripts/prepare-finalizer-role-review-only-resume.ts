/** Read-only, local-only authority proposal for adopting the already published
 * and created finalizer stage after exact passive Role dependency review. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',region='us-east-1';
assert.match(account,/^[0-9]{12}$/);
const base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const proposal=join(base,'step5-finalizer-role-iam-recovery-proposal-20261105-attempt2');
const stage=join(base,'step5-finalizer-role-iam-six-stage-execution-20261105/finalizer');
const out=join(base,'step5-finalizer-role-passive-review-resume-20261105');
const approvalId='RESEARCH-FAST-PATH-FINALIZER-ROLE-PASSIVE-DEPENDENCY-REVIEW-ONLY-RESUME-20261105';
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const hashFile=(path:string)=>sha(readFileSync(path));
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const save=(name:string,value:unknown)=>{const path=join(out,name);assert(!existsSync(path));const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(path,bytes,{flag:'wx'});return sha(bytes);};
const cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],
  {encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:64e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const template=(changeSet?:string)=>{const body=cli(['cloudformation','get-template','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--template-stage','Original',...(changeSet?['--change-set-name',changeSet]:[])]).TemplateBody;return typeof body==='string'?JSON.parse(body):body;};

assert.equal(hashFile(join(proposal,'manifest.json')),'sha256:935bce3bc6912b0303a7ec9e97093f048a69178fee767491860b4233b4c3d288');
assert.equal(hashFile(join(proposal,'packet.json')),'sha256:5688706622d0a725901ca5f79ce0f7661892262789de58589912ee57ec932d68');
const metadata=JSON.parse(readFileSync(join(stage,'metadata.json'),'utf8'));
assert.equal(metadata.name,'research-fast-path-step5-finalizer-f99c8bcd220ae6d1');
assert.equal(metadata.beforeTemplateHash,'sha256:910cd985abd1192130708077c365e8862bb68ddd1f311bd78d8311a95c801fb9');
assert.equal(metadata.afterTemplateHash,'sha256:f99c8bcd220ae6d176f689da2b0cd79f05eff5c322a2e4303968161573971e7c');
const publish=JSON.parse(readFileSync(join(stage,'publish-readback.json'),'utf8'));
const create=JSON.parse(readFileSync(join(stage,'create-ack.json'),'utf8'));
const review=JSON.parse(readFileSync(join(stage,'review.json'),'utf8'));
assert.equal(publish.hash,metadata.afterTemplateHash);assert.equal(create.name,metadata.name);
assert.equal(review.reviewed.reviewPassed,true);assert.equal(review.reviewed.effectsHash,'sha256:e387d1337cbe162431ec71c17c545e492e7e46b3e1ce0bfd77b16bd2acbe742b');

const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const stacks:any={};for(const name of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane']){const row=cli(['cloudformation','describe-stacks','--stack-name',name]).Stacks[0];assert.equal(row.StackStatus,'UPDATE_COMPLETE');stacks[name]=row.StackStatus;}
for(const desired of ['RUNNING','PENDING'])assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status',desired]).taskArns,[]);
for(const suffix of ['scientific-v2','scientific-launch','scientific-observer','scientific-finalizer-companion'])assert.deepEqual(
  cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:${region}:${account}:stateMachine:adaptive-rho-dev-${suffix}`,'--status-filter','RUNNING']).executions,[]);
const target='v2-adaptive-e2e-20261105050000';
for(const pk of [`SCIENTIFIC_CAMPAIGN#${target}`,`ADMISSION#${target}`,`SCIENTIFIC_VALIDATOR_GRANT#${target}`,`SCIENTIFIC_OBSERVER_GRANT#${target}`,`SCIENTIFIC_LAUNCH_GRANT#${target}`,`SCIENTIFIC_UPSTREAM_RUNTIME#${target}`]){const sk=pk.startsWith('SCIENTIFIC_UPSTREAM_RUNTIME#')?'BINDING':'STATE';assert.equal(cli(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify({pk:{S:pk},sk:{S:sk}}),'--consistent-read']).Item,undefined);}
const standard=cli(['cloudformation','describe-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',metadata.name,'--no-include-property-values']);
const detailed=cli(['cloudformation','describe-change-set','--stack-name','AdaptiveRhoPlatform-dev-ExecutionPlane','--change-set-name',metadata.name,'--include-property-values']);
for(const view of [standard,detailed]){assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');assert(!view.NextToken);}
assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(create.changeSetId.replace('<ACCOUNT_ID>',account),standard.ChangeSetId);
const selected=(view:any)=>view.Changes.filter((x:any)=>['ScientificV2FinalizerFunction','ScientificV2FinalizerRole'].includes(x.ResourceChange?.LogicalResourceId));
const roleEffect=selected(standard).find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange.Details.filter((x:any)=>x.Target?.Name==='Role');
assert.equal(roleEffect.length,1);assert.deepEqual(roleEffect[0],{Target:{Attribute:'Properties',Name:'Role',RequiresRecreation:'Never'},Evaluation:'Dynamic',ChangeSource:'ResourceAttribute',CausingEntity:'ScientificV2FinalizerRole.Arn'});
const detailedFunction=selected(detailed).find((x:any)=>x.ResourceChange.LogicalResourceId==='ScientificV2FinalizerFunction').ResourceChange;
assert.equal(detailedFunction.Details.filter((x:any)=>x.Target?.Name==='Role').length,0);
const beforeContext=JSON.parse(detailedFunction.BeforeContext),afterContext=JSON.parse(detailedFunction.AfterContext);
assert.equal(beforeContext.Properties.Role,afterContext.Properties.Role);assert.match(beforeContext.Properties.Role,/^arn:aws:iam::[0-9]{12}:role\/adaptive-rho-dev-scientific-finalizer$/);
const live=template(),proposed=template(metadata.name);assert.equal(sha(JSON.stringify(live)),metadata.beforeTemplateHash);assert.equal(sha(JSON.stringify(proposed)),metadata.afterTemplateHash);
mkdirSync(out,{recursive:false});
const diagnosticHash=save('diagnostic.redacted.json',{capturedAt:new Date().toISOString(),changeSetId:standard.ChangeSetId,standard:selected(standard),detailed:selected(detailed),liveTemplateHash:metadata.beforeTemplateHash,proposedTemplateHash:metadata.afterTemplateHash,passiveRoleDependencyExact:true});
const sourcePaths=['infra/lib/scientific-active-rebind-review-v2.ts','infra/test/scientific-active-rebind-review-v2.test.ts','infra/scripts/run-research-fast-path-step5-deployment-stage.ts','infra/scripts/prepare-finalizer-role-review-only-resume.ts',
  relative(root,join(proposal,'manifest.json')),relative(root,join(proposal,'packet.json')),relative(root,join(stage,'metadata.json')),relative(root,join(stage,'publish-readback.json')),relative(root,join(stage,'create-ack.json')),relative(root,join(stage,'review.json'))].map(x=>x.replaceAll('\\','/'));
const inventory=Object.fromEntries(sourcePaths.map(path=>[path,hashFile(join(root,path))]));const sourceInventoryHash=save('source-inventory.json',inventory);
const preflightHash=save('preflight.redacted.json',{capturedAt:new Date().toISOString(),identity:{role:'AdaptiveRhoPlatformDeploymentRole'},stacks,workloadIdle:true,targetIdentityAbsent:true,changeSetStatus:standard.Status,executionStatus:standard.ExecutionStatus,awsWrites:0});
const limits={adoptedFinalizerTemplatePublications:1,adoptedFinalizerCreateChangeSets:1,executeExistingFinalizerChangeSet:1,remainingTemplatePutObject:4,remainingCreateChangeSet:4,remainingExecuteChangeSet:4,routingInsert:1,operatorMutations:4,parentWorkflowStarts:1,automaticRetries:false};
const manifest={schemaVersion:'research-fast-path.finalizer-role-passive-review-resume-manifest.1',approvalId,targetCampaign:target,sourceInventoryHash,preflightHash,diagnosticHash,priorManifestHash:'sha256:935bce3bc6912b0303a7ec9e97093f048a69178fee767491860b4233b4c3d288',priorPacketHash:'sha256:5688706622d0a725901ca5f79ce0f7661892262789de58589912ee57ec932d68',reviewedEffectsHash:review.reviewed.effectsHash,changeSetId:standard.ChangeSetId,publicationReceiptHash:hashFile(join(stage,'publish-readback.json')),createReceiptHash:hashFile(join(stage,'create-ack.json')),limits};
const manifestHash=save('manifest.json',manifest);
const packet={schemaVersion:'research-fast-path.finalizer-role-passive-review-resume-packet.1',approvalId,targetCampaign:target,manifestHash,sourceInventoryHash,preflightHash,diagnosticHash,changeSet:{name:metadata.name,id:standard.ChangeSetId,templateHash:metadata.afterTemplateHash,reviewedEffectsHash:review.reviewed.effectsHash},adoptions:{publicationReceiptHash:manifest.publicationReceiptHash,createReceiptHash:manifest.createReceiptHash},continuation:{stages:['finalizer-execute-verify','companion','registered-hosts','remaining-workflows','parent','routing','operator','monitor','result-verification']},limits};
const packetHash=save('packet.json',packet);
console.log(JSON.stringify({status:'PASS',directory:relative(root,out).replaceAll('\\','/'),approvalId,sourceInventoryHash,diagnosticHash,preflightHash,manifestHash,packetHash,awsWrites:0},null,2));
