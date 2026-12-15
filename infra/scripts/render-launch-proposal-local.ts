/** Offline fixture rendering + package verification. Output is NOT deployable. */
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';import {resolve,join,relative} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {launchFixtureV2} from '../test/scientific-launch-fixture-v2.js';
import {scientificLaunchResourcesV2,scientificLaunchPoliciesV2,launchingDispatcherUpdateV2} from '../lib/scientific-launch-resources-v2.js';
import {priceLaunchAdmissionV2} from '../lib/scientific-launch-admission-v2.js';
import {scientificWorkflowDefinitionV2} from '../lib/scientific-workflow-definition-v2.js';
import {patchLaunchParentDefinitionV2} from '../lib/scientific-launch-template-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),f=launchFixtureV2();assert.equal(process.argv.length,4);
function artifact(folder:string,kind:string){const dir=resolve(root,folder),r=relative(artifacts,dir);assert(!r.startsWith('..')&&!r.includes(':'));
 const m=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));assert.equal(m.kind,kind);assert.equal(m.uploaded,false);assert.equal(m.repeatedBuildsMatch,true);
 for(const build of m.builds){const zip=readFileSync(join(dir,build.zip));assert.equal(createHash('sha256').update(zip).digest('hex'),build.sha256);assert.equal(zip.length,build.bytes);assert.equal(build.sha256,m.builds[0].sha256);}
 // Fresh child imports compiled code without credentials or valid pins. The
 // handler must fail before client creation; no AWS request can be issued.
 const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH};
 execFileSync(process.execPath,['-e','const assert=require("node:assert/strict");const m=require(process.argv[1]);assert.equal(typeof m.handler,"function");m.handler({},{}).then(()=>process.exit(2),e=>{assert.match(e.message,/unconfirmed/);});',join(dir,'build-1/index.js')],{env,timeout:10000,stdio:'pipe'});
 return {code:{bucket:`cdk-hnb659fds-assets-${f.plan.account}-us-east-1`,key:m.key,versionId:'LOCAL-FIXTURE-NOT-UPLOADED',sha256Base64:Buffer.from(m.builds[0].sha256,'hex').toString('base64')},receipt:{kind,folder:relative(root,dir).replaceAll('\\','/'),sha256:m.builds[0].sha256,bytes:m.builds[0].bytes,importAndInvalidPinsPassed:true}};
}
const c=artifact(process.argv[2],'controller'),d=artifact(process.argv[3],'launching-dispatcher');
const pins={dispatcherArn:f.grant.controllerArn.replace('controller:1','dispatcher:2'),observer:{account:f.plan.account,campaignId:f.plan.campaignId,configurationHash:f.plan.configurationHash,scopeHash:f.plan.configurationHash,pin:{functionArn:f.grant.controllerArn.replace('controller','validator'),codeHash:f.plan.configurationHash},observerPlan:f.grant.observerPlan,availableMicroUsd:200000}};
const resources=scientificLaunchResourcesV2(f.grant,f.plan,c.code),policies=scientificLaunchPoliciesV2(f.grant,f.plan),dispatcher=launchingDispatcherUpdateV2(pins,f.grant,f.plan,d.code);
const base=scientificWorkflowDefinitionV2(Object.fromEntries(scientificStagesV2.map(s=>[s,`https://sqs.us-east-1.amazonaws.com/${f.plan.account}/adaptive-rho-dev-scientific-v2-${s}`])) as any,'LOCAL-FIXTURE-GATE');
const parent=patchLaunchParentDefinitionV2(base,contentHash(Buffer.from(JSON.stringify(base))),pins.dispatcherArn);
const count=JSON.stringify(policies.controller).length,policySizes=[resources.ScientificV2ControllerPolicyA,resources.ScientificV2ControllerPolicyB].map(p=>JSON.stringify(p.Properties.PolicyDocument).length);assert(policySizes.every(n=>n<=6144));assert.equal(Object.keys(resources).length,9);
const directory=join(artifacts,'launch-local-proposal-'+randomUUID());mkdirSync(directory);
const write=(name:string,value:unknown)=>writeFileSync(join(directory,name),JSON.stringify(value,null,2),{flag:'wx'});
write('resources.fixture.json',{Metadata:{LocalDraftOnly:true,AccountIsFixture:true,DeployAuthorized:false,LaunchAuthorized:false},Resources:resources});write('dispatcher-update.fixture.json',dispatcher);write('parent-update.fixture.json',parent);write('policies.fixture.json',policies);
const review={localOnly:true,deployable:false,uploaded:false,artifacts:[c.receipt,d.receipt],newResources:9,newDispatcherVersion:1,existingExecutionResourcesChanged:['ScientificV2DispatcherFunction','ScientificV2DispatcherRole'],parentDispatchStatesChanged:6,controllerCombinedPolicyCharacters:count,controllerManagedPolicyCharacters:policySizes,budget:priceLaunchAdmissionV2(f.grant),missingLiveInputs:['fresh template hashes and active version inventory','exact S3 plan/settings versions and task definition revisions','reviewed current prices and revised overhead allocation','cloud publication/deployment/IAM/runtime approvals']};write('review.json',review);
console.log(JSON.stringify({directory,localOnly:true,resourceCount:9,controllerManagedPolicyCharacters:policySizes,controllerLaunchReservedMicroUsd:review.budget.reservedMicroUsd,packagesVerified:2,uploaded:false}));
