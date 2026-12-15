/** Local-only review against saved redacted live baseline. Produces ZERO-account
 * previews, NOT deployable artifacts or a claim that ECR images were published. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchAdaptiveFoundation,adaptiveGatewayImagePolicy} from '../lib/adaptive-foundation-template.js';
const root=resolve(__dirname,'../..'),baselineDir=join(root,'artifacts/step14b/adaptive-baseline-122f4f38-653e-47be-bb7c-139767a49f02'),
 out=join(root,'artifacts/step14b/adaptive-foundation-review-'+randomUUID()),account='000000000000',hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
assert.equal(process.argv.length,2);mkdirSync(out);
const baseline=JSON.parse(readFileSync(join(baselineDir,'ExecutionPlane-template.json'),'utf8').replaceAll('<ACCOUNT_ID>',account)),
 images={host:'sha256:2968e9c45bd87e284a3b84dd667efe045949d10d612375375e785a51834e9497',worker:'sha256:2653ecf504bfd7df5a68ad90572221f183f9739683bdaee124161db8e8f7cf98'},
 patch=patchAdaptiveFoundation(baseline,hash(baseline),account,images);
// Exact redacted document observed by ecr:GetRepositoryPolicy2026-09-16.
const ecr={Version:'2012-10-17',Statement:[{Sid:'OnlyScientificValidatorImageRetrieval',Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},
 Action:['ecr:BatchGetImage','ecr:GetDownloadUrlForLayer'],Condition:{ArnLike:{'aws:SourceArn':[
  `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator`,
  `arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-validator:*`]}}}]},
 ecrNext=adaptiveGatewayImagePolicy(ecr,hash(ecr),account);
const files={'execution-template.preview.json':patch.template,'ecr-policy-baseline.preview.json':ecr,'ecr-policy-proposed.preview.json':ecrNext};
for(const[name,value]of Object.entries(files))writeFileSync(join(out,name),JSON.stringify(value,null,2),{flag:'wx'});
const report={schemaVersion:'14B.adaptive-foundation-review.1',createdAt:new Date().toISOString(),cloudWrites:0,deployable:false,
 accountIsPlaceholder:true,imagesAreLocalPlatformCandidates:true,publishedImageVerificationRequired:true,
 baselineDirectory:baselineDir.slice(root.length+1).replaceAll('\\','/'),baselineHashAfterAccountRedaction:hash(baseline),
 baselineLiveHash:JSON.parse(readFileSync(join(baselineDir,'ExecutionPlane-live-template-hash.json'),'utf8')).sha256,
 added:patch.added,modified:patch.modified,removed:patch.removed,beforeResources:Object.keys(baseline.Resources).length,afterResources:Object.keys(patch.template.Resources).length,
 imageCandidates:images,ecrPolicyAddsOnly:'OnlyAdaptiveGatewayImageRetrieval',templateFiles:Object.fromEntries(Object.entries(files).map(([name,v])=>[name,hash(v)])),
 sourcePins:Object.fromEntries(['infra/lib/adaptive-foundation-template.ts','infra/lib/adaptive-dp-iam.ts','src/AdaptiveRho.Worker/DynamoStorageScope.cs',
  'src/AdaptiveRho.Worker/DynamoDistinguishedPointStore.cs','src/AdaptiveRho.Worker/Program.cs'].map(n=>[n,contentHash(readFileSync(join(root,n)))])),
 watchdogUnchanged:true,scientificParentUnchanged:true,newGatewayReservedConcurrency:0,newWorkerHasNoPermissions:true,
 workloadAuthorized:false,launchAuthorized:false};
writeFileSync(join(out,'review.json'),JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify({out,...report}));
