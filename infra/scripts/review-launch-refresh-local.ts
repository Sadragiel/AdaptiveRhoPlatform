/** OFFLINE review using a fixed historical illustrative clock. Output is NOT
 * a deployable template or live approval. No SDK/CLI/cloud operations here. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {refreshLaunchExecutionV2,refreshLaunchControlV2} from '../lib/scientific-launch-refresh-v2.js';
import {reviewScientificBudgetCompositionV2} from '../lib/scientific-budget-composition-v2.js';
const account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const root=resolve(__dirname,'../..'),base=join(root,'artifacts/step14b/launch-b1-edfd6de3-61a9-4ce8-9cce-96f822fb6e9e');
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v)));
const execution=read(join(base,'ExecutionPlane.redacted.json')),control=read(join(base,'ControlPlane.redacted.json'));
assert.equal(hash(execution),'sha256:e4fce96ddf40eea52da3f55e46e54e1e2d93d22433832baf95226fda6356e9f4');
assert.equal(hash(control),'sha256:b02b67a0a47686897cec60558526c65248a816f26020db546f0cacbc5a7b1810');
const bytes=Buffer.from(readFileSync(join(root,'artifacts/step14b/bound-launch-plan-7d421ab6-c044-49bf-b9ed-758ce1c33ee3/launch-plan.redacted.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
assert.equal(contentHash(bytes),'sha256:1aced14c9b2f87fd941bdc83f9b46f5b7d823a44dc1a3bcc997a438c3deec78d');
const plan=JSON.parse(bytes.toString()),candidate=read(join(base,'candidate-budget.redacted.json'));
const now=Date.parse(read(join(base,'scope.json')).createdAt)/1000;
const grant={...candidate.grant,deadline:now+20*3600,controllerArn:candidate.grant.controllerArn.replace(/:1$/,':2'),workflowArn:candidate.grant.workflowArn.replace(/:1$/,':2')};
const oldPins=JSON.parse(execution.Resources.ScientificV2DispatcherFunction.Properties.Environment.Variables.SCIENTIFIC_DISPATCHER_PINS);
const pins={...oldPins,dispatcherArn:oldPins.dispatcherArn.replace(/:2$/,':3')};
const publication=read(join(root,'docs/aws/step14b-launch-r1-publication.json'));
const code=(kind:string)=>{const r=publication.objects.find((x:any)=>x.kind===kind);assert(r.verifiedByVersionRead);return {bucket:publication.bucket_template,key:r.key,versionId:r.version_id,sha256Base64:r.checksum_sha256_base64};};
const e=refreshLaunchExecutionV2(execution,hash(execution),grant,plan,pins,code('controller'),code('launching-dispatcher'),now);
const c=refreshLaunchControlV2(control,hash(control),oldPins.dispatcherArn,pins.dispatcherArn);
for(const [before,after,added,modified]of [[execution,e.template,e.added,e.modified],[control,c.template,c.added,c.modified]] as any[]){
 assert.deepEqual(Object.keys(after.Resources).sort(),[...Object.keys(before.Resources),...added].sort());
 for(const id of Object.keys(before.Resources))if(!modified.includes(id))assert.deepEqual(before.Resources[id],after.Resources[id]);
 for(const k of Object.keys(before))if(k!=='Resources')assert.deepEqual(before[k],after[k]);
}
const reserve=reviewScientificBudgetCompositionV2({...candidate,launch:grant,now,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000});
const directory=join(root,'artifacts/step14b/launch-refresh-local-'+randomUUID());mkdirSync(directory);
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:any)=>writeFileSync(join(directory,name),scrub(v),{flag:'wx'});
save('ExecutionPlane.ILLUSTRATIVE-NOT-DEPLOYABLE.json',e.template);save('ControlPlane.ILLUSTRATIVE-NOT-DEPLOYABLE.json',c.template);
const result={reviewKind:'offline-illustrative-clock-only',deployable:false,deadlineApproved:false,financialReviewComplete:false,
 illustrativeClock:now,illustrativeDeadline:grant.deadline,execution:{added:e.added,modified:e.modified,implicitRetainedReplacement:e.implicitRetainedReplacement,resources:Object.keys(e.template.Resources).length},control:{added:c.added,modified:c.modified,resources:Object.keys(c.template.Resources).length},reserve,
 actualPreparationRequires:'fresh live baseline/version/inactivity checks, final timing and separately approved preview; no use of these illustrative templates'};
save('review.json',result);console.log(scrub({directory,...result}));
