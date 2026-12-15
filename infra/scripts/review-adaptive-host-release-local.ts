/** Saved readback + real build pins. ZERO-account preview, never a deploy file.
 * Only the new unfunded campaign names and 60s cooperative task cap are prospective.
 * No future Lambda version, money, rates, deadline, dataset or R is invented. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchAdaptiveConfiguredHosts} from '../lib/adaptive-host-release-template.js';
import type {AdaptiveRegistryDeploymentProfile} from '../lib/adaptive-registered-hosts.js';
const root=resolve(__dirname,'../..'),artifacts=join(root,'artifacts/step14b'),account='000000000000',
 host='adaptive-host-package-2bc6cfe392a54a448dafd429c0db7514',worker='adaptive-worker-package-3c77bda3ea57496bb132b7d63008e76a',
 foundation='adaptive-foundation-release-20260917',old='adaptive-baseline-ef890666-29fe-4c5e-ad0e-9c32170411ad',
 image='sha256:3972aebd3d0027db6de16ecfbb2dbfaf7a5bdf3ee705e31fcdd12ab93da5ac10',
 read=(path:string)=>JSON.parse(readFileSync(join(artifacts,path),'utf8').replaceAll('<ACCOUNT_ID>',account)),
 hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
assert.equal(process.argv.length,2);
const baseline=read(foundation+'/template.redacted.json'),foundationProof=read(foundation+'/verified.json'),summary=read(old+'/ExecutionPlane-summary.json'),
 hostPackage=read(host+'/package.json'),workerPackage=read(worker+'/package.json'),qa=read(host+'/verification-1789598276959/verification.json'),
 workerImage='sha256:2653ecf504bfd7df5a68ad90572221f183f9739683bdaee124161db8e8f7cf98';
assert.equal(qa.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(qa.packageHash,contentHash(readFileSync(join(artifacts,host,'package.json'))));
for(const[file,pin]of Object.entries(hostPackage.hashes))assert.equal(contentHash(readFileSync(join(artifacts,host,file))),pin);
const runtime={cluster:`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,taskDefinition:foundationProof.readback.taskDefinition,
 imageDigest:workerImage,codeRevision:'6d7b466af25e52d419254740b9fa75e9983b02d9',workerDllSha256:workerPackage.pins['AdaptiveRho.Worker.dll'],
 taskRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-worker`,executionRole:`arn:aws:iam::${account}:role/adaptive-rho-dev-adaptive-task-execution`,
 subnetIds:summary.Parameters.find((p:any)=>p.ParameterKey==='ReviewedPublicSubnets').ParameterValue.split(','),
 securityGroupId:summary.Outputs.find((p:any)=>p.OutputKey==='WorkerSecurityGroupId').OutputValue,bucket:`adaptive-rho-dev-artifacts-${account}-us-east-1`,taskSeconds:60,stopGraceSeconds:30},
 inventory={schemaVersion:'14B.adaptive-build-inventory.1',hostPlatformDigest:image,hostPackageHash:contentHash(readFileSync(join(artifacts,host,'package.json'))),
  hostCodeHash:hostPackage.hashes['host.cjs'],hostRuntimeManifestHash:hostPackage.hashes['host-runtime.json'],workerPlatformDigest:workerImage,
  workerPackageHash:contentHash(readFileSync(join(artifacts,worker,'package.json'))),workerRuntimeHash:workerPackage.hashes['runtime.json'],
  runtime,taskTemplateHash:hash(baseline.Resources.AdaptiveWorkerTask),equationSourceHash:qa.runtime.equationSourceHash},
 profile:AdaptiveRegistryDeploymentProfile={schemaVersion:'14B.adaptive-registry-deployment.2',parentCampaign:'v2-adaptive-acceptance-20260917',
  adaptiveCampaign:'adaptive-acceptance-20260917',runtime,runtimeInventoryHash:hash(inventory),validatorSourceHash:qa.runtime.equationSourceHash,executionEnvironment:'aws',
  controller:{executionName:'adaptive-acceptance-20260917'},gateway:{roleId:foundationProof.readback.workerRoleId,urlDomain:foundationProof.readback.urlDomain}},
 patch=patchAdaptiveConfiguredHosts(baseline,hash(baseline),profile,image),out=join(artifacts,'adaptive-host-release-review-'+randomUUID());
mkdirSync(out);
const files={'inventory.preview.json':inventory,'profile.preview.json':profile,'execution-template.preview.json':patch.template},
 report={schemaVersion:'14B.adaptive-host-release-review.1',createdAt:new Date().toISOString(),awsCalls:0,accountIsPlaceholder:true,deployable:false,
  hostImagePublished:false,sourceBaseline:foundation+'/verified.json',profileProvenance:{actualSavedWorkerIdentity:true,actualSavedNetwork:true,actualLocalHostPins:true,
   prospective:['parentCampaign','adaptiveCampaign','controller.executionName','runtime.taskSeconds=60'],numericLambdaVersionsNotGuessed:true},
  added:patch.added,modified:patch.modified,removed:patch.removed,beforeResources:Object.keys(baseline.Resources).length,afterResources:Object.keys(patch.template.Resources).length,
  imageCandidate:image,files:Object.fromEntries(Object.entries(files).map(([n,v])=>[n,hash(v)])),
  sourcePins:Object.fromEntries(['infra/lib/adaptive-host-release-template.ts','infra/scripts/review-adaptive-host-release-local.ts'].map(p=>[p,contentHash(readFileSync(join(root,p)))])),
  allHostsConcurrencyZero:true,newRolesLogsOnly:true,gatewayAliasUnchanged:true,workerTaskAndPermissionsUnchanged:true,watchdogUnchanged:true,parentUnchanged:true,
  runtimePermissionsEnabled:false,launchAuthorized:false,requiresFreshCloudReadback:true};
for(const[n,v]of Object.entries({...files,'review.json':report}))writeFileSync(join(out,n),JSON.stringify(v,null,2),{flag:'wx'});
console.log(JSON.stringify({out,...report}));
