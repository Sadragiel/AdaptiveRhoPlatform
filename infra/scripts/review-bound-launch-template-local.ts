/** Structural review with real artifact pins. Financial/deadline fields are
 * explicit placeholders: emitted template MUST NOT be deployed. No AWS calls. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {join,resolve,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {patchLaunchExecutionTemplateV2,patchLaunchParentDefinitionV2} from '../lib/scientific-launch-template-v2.js';
import {priceLaunchAdmissionV2,type LaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {allocateObserverBudgetV2} from '../lib/scientific-observer-budget-v2.js';
const root=resolve(__dirname,'../..'),account=process.argv[2];assert.match(account,/^[0-9]{12}$/);assert.equal(process.argv.length,3);
const inventory=join(root,'artifacts/step14b/launch-group-a-inventory-bd4f9ac6-eeba-4a6b-918c-2e8c453a72a1');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const planBytes=Buffer.from(readFileSync(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
const plan=parseLaunchPlanV2(planBytes);assert.equal(contentHash(planBytes),'sha256:1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d');
const baseline=read(join(inventory,'ExecutionPlane-template.redacted.json')),summary=read(join(inventory,'ExecutionPlane-summary.redacted.json'));
assert.equal(contentHash(Buffer.from(JSON.stringify(baseline))),summary.templateHash);
const pins=JSON.parse(baseline.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS);pins.dispatcherArn=pins.dispatcherArn.replace(/:1$/,':2');
const observer=pins.observer.observerPlan,deadline=observer.rateValidUntil-1;
const grant:LaunchAdmissionV2={campaignId:plan.campaignId,configurationHash:plan.configurationHash,controllerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-controller:1`,workflowArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch:1`,
 plan:{key:`scientific-v2/launch-plans/${plan.campaignId}/${contentHash(planBytes).slice(7)}.json`,version:'Rd8i5X5NRC3Sb5Uk9U3lh1bJmoEwvEZl',sha256:contentHash(planBytes),bytes:planBytes.length},
 deadline,rateExpiry:observer.rateValidUntil,rateId:observer.rateId,microUsdPerGiBSecond:observer.microUsdPerGiBSecond,microUsdPerRequest:observer.microUsdPerRequest,microUsdPerTransition:observer.microUsdPerTransition,otherServicesMicroUsd:1,observerPlan:observer};
const receipt=read(join(root,'docs/aws/step14b-launch-zip-publication.json'));
const code=(kind:string)=>{const o=receipt.objects.find((v:any)=>v.kind===kind);assert(o.verified_by_exact_version_read);return {bucket:receipt.bucket_template,key:o.key,versionId:o.version_id,sha256Base64:o.checksum_sha256_base64};};
const patch=patchLaunchExecutionTemplateV2(baseline,summary.templateHash,grant,plan,pins,code('controller'),code('launching-dispatcher'));
assert.equal(patch.added.length,10);
for(const [id,value]of Object.entries(baseline.Resources))if(!patch.modified.includes(id))assert.deepEqual(patch.template.Resources[id],value);
const parent=JSON.parse(read(join(inventory,'ScientificV2Workflow80641A01-workflow.redacted.json')).definition);
const parentPatch=patchLaunchParentDefinitionV2(parent,contentHash(Buffer.from(JSON.stringify(parent))),pins.dispatcherArn);
const env=patch.template.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables;
const policySizes=['ScientificV2ControllerPolicyA','ScientificV2ControllerPolicyB'].map(id=>JSON.stringify(patch.template.Resources[id].Properties.PolicyDocument).length);
const report={deployable:false,awsCalls:0,baselineHash:summary.templateHash,additions:patch.added,modified:patch.modified,unchangedExistingResources:83,
 controllerPolicyCharacters:policySizes,dispatcherEnvironmentBytes:Object.entries(env).reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v as string),0),
 launchReserveMicroUsd:priceLaunchAdmissionV2(grant).reservedMicroUsd,observerReserveMicroUsd:allocateObserverBudgetV2(observer,200000,deadline).reservedMicroUsd,
 placeholders:['deadline = existing rate expiry minus one; NOT a launch window','otherServicesMicroUsd = 1 for structural validation only; NOT a cost estimate'],
 unresolved:['fresh rates/full service reserve','user-approved campaign deadline','full ControlPlane CFN patch (parent definition-only diff provided)','fresh cloud baseline before change set']};
const dir=join(root,'artifacts/step14b/bound-launch-template-review-'+randomUUID());mkdirSync(dir);
const save=(name:string,v:unknown)=>writeFileSync(join(dir,name),JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'),{flag:'wx'});
save('review.json',report);save('execution.NOT-DEPLOYABLE.redacted.json',patch.template);save('parent-definition-diff.redacted.json',parentPatch);
console.log(JSON.stringify({directory:relative(root,dir).replaceAll('\\','/'),...report}));
