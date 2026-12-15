/** Local only. Real account binding stays in memory; persisted plan is redacted.
 * Publication must reconstruct exact compact bytes and verify the recorded hash. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2,type LaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {scientificStagesV2} from '../lib/scientific-work-contract-v2.js';
const root=resolve(__dirname,'../..'),account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const inventory=join(root,'artifacts/step14b/launch-group-a-inventory-bd4f9ac6-eeba-4a6b-918c-2e8c453a72a1');
const settings=join(root,'artifacts/step14b/launch-settings-eefd3744-c383-4ae8-8dbc-40a53036f0a9');
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const scope=read(join(root,'artifacts/step14b/scientific-runtime-20260913/scope.json'));
assert.equal(contentHash(Buffer.from(JSON.stringify(scope.configuration))),scope.boundary.configurationHash);
const validated=read(join(root,'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523/preparation.json'));
const manifest=read(join(settings,'manifest.json'));
const receipt=read(join(settings,'publication/complete-0546eb4c-95b5-42ae-9c46-a039d58b7263.json'));
assert.equal(contentHash(readFileSync(join(settings,'manifest.json'))),'sha256:'+receipt.manifestSha256);
assert.equal(receipt.objects.length,7);assert.equal(receipt.overwrites,0);
const network=read(join(inventory,'network-review.json'));
assert.equal(network.ingressRules,0);assert(network.selected[0].activeInternetRoute);
const plan:LaunchPlanV2={version:'14B.launch-plan.1',account,campaignId:scope.boundary.campaign,configurationHash:scope.boundary.configurationHash,
 network:{subnet:network.selected[0].subnet,securityGroup:network.securityGroup,capacityProvider:'FARGATE'},stages:{} as LaunchPlanV2['stages']};
assert.equal(manifest.campaign,plan.campaignId);assert.equal(validated.configurationHash,plan.configurationHash);
for(const stage of scientificStagesV2){
 const title=stage[0].toUpperCase()+stage.slice(1);
 const definition=read(join(inventory,`ScientificV2${title}Task-definition.redacted.json`)).taskDefinition;
 const image=definition.containerDefinitions[0].image.split('@')[1];assert.equal(image,validated.images[stage]);
 assert.equal(definition.cpu,'1024');assert.equal(definition.memory,'2048');assert.equal(definition.status,'ACTIVE');
 assert.equal(definition.runtimePlatform.cpuArchitecture,'X86_64');assert.equal(definition.runtimePlatform.operatingSystemFamily,'LINUX');
 const refs=manifest.objects.filter((o:any)=>o.stage===stage).map((o:any)=>{
  assert.equal(contentHash(readFileSync(join(settings,o.file))),o.sha256);
  const r=receipt.objects.find((v:any)=>v.file===o.file);assert(r&&r.verifiedByExactVersionRead);
  for(const k of ['key','sha256','bytes'])assert.equal(r[k],o[k]);
  return {key:r.key,version_id:r.version_id,sha256:r.sha256,bytes:r.bytes};
 });
 plan.stages[stage]={taskDefinition:definition.taskDefinitionArn.replaceAll('<ACCOUNT_ID>',account),imageDigest:image,codeRevision:scope.boundary.codeRevision,workerSeconds:420,settings:refs};
}
const bytes=Buffer.from(JSON.stringify(plan));assert.deepEqual(parseLaunchPlanV2(bytes),plan);
const redacted=bytes.toString('utf8').replaceAll(account,'<ACCOUNT_ID>');
assert.equal(contentHash(Buffer.from(redacted.replaceAll('<ACCOUNT_ID>',account))),contentHash(bytes));
const directory=join(root,'artifacts/step14b/bound-launch-plan-'+randomUUID());mkdirSync(directory);
writeFileSync(join(directory,'launch-plan.redacted.json'),redacted,{flag:'wx'});
const review={localOnly:true,uploaded:false,runtimeAuthorized:false,sha256:contentHash(bytes),bytes:bytes.length,
 key:`scientific-v2/launch-plans/${plan.campaignId}/${contentHash(bytes).slice(7)}.json`,
 bucket:'adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1',settings:7,stages:6,normalWorkerStarts:7,
 proposedCapacityProvider:'FARGATE',proposedWorkerSeconds:420,taskVcpu:1,taskMemoryGiB:2,
 limitations:['Inventory snapshot, not a fresh cloud check','Provider/deadline proposals do not authorize launch','Code revision is frozen source baseline; image digest identifies packaged code','Full service cost reserve and launch grants still need closure','Persisted redacted plan must be account-bound and hash-checked before upload']};
writeFileSync(join(directory,'review.json'),JSON.stringify(review,null,2),{flag:'wx'});
console.log(JSON.stringify({directory:relative(root,directory).replaceAll('\\','/'),...review}));
