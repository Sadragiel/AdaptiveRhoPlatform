import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {retainAdaptiveGatewayUrl} from '../lib/adaptive-host-retention.js';
import {reviewAdaptiveHostReleaseChangeSet} from '../lib/adaptive-host-release.js';
import {adaptiveConfiguredHostIds} from '../lib/adaptive-host-release-template.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../../artifacts/step14b'),
 load=(file:string)=>JSON.parse(readFileSync(resolve(root,file),'utf8')),
 review='adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0',
 views='adaptive-host-change-views-ade1b497-9ca0-43af-8736-101066e7c84d',
 baseline=load(review+'/ExecutionPlane-template.json'),target=load(review+'/proposed-template.json'),
 standard=load(views+'/standard.json'),detailed=load(views+'/detailed.json'),
 hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));

test('recorded read-only views identify the same unexecuted change set but differ in resource inventory',()=>{
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);
 assert.equal(standard.ExecutionStatus,'AVAILABLE');assert.equal(detailed.ExecutionStatus,'AVAILABLE');
 for(const cs of [standard,detailed]){
  assert.equal(cs.Status,'CREATE_COMPLETE');assert(!cs.NextToken);assert(!cs.IncludeNestedStacks);
  const c=cs.Changes.map((v:any)=>v.ResourceChange);
  assert.deepEqual(c.filter((v:any)=>v.Action==='Add').map((v:any)=>v.LogicalResourceId).sort(),[...adaptiveConfiguredHostIds].sort());
  assert.equal(c.length,16);assert.throws(()=>reviewAdaptiveHostReleaseChangeSet(cs,target));
 }
 const ids=(cs:any)=>cs.Changes.map((v:any)=>v.ResourceChange).filter((v:any)=>v.Action==='Modify').map((v:any)=>v.LogicalResourceId).sort();
 assert.deepEqual(ids(standard),['AdaptiveGatewayFunction','AdaptiveGatewayUrl','AdaptiveWorkerTask']);
 assert.deepEqual(ids(detailed),['AdaptiveGatewayFunction','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow']);
});
test('unchanged recorded templates and live ASL do not justify ignoring Conditional entries or truncated previews',()=>{
 const result=load(views+'/complete.json');assert.equal(result.awsWrites,0);
 for(const w of result.workflows){
  assert(w.liveDefinitionEqualsTemplate);assert.deepEqual(w.definitionDifferences,[]);
  const actual=load(views+'/'+w.id+'.json');
  assert.deepEqual(JSON.parse(actual.definition),baseline.Resources[w.id].Properties.Definition);
  assert.deepEqual(target.Resources[w.id],baseline.Resources[w.id]);
  const c=detailed.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId===w.id).ResourceChange;
  assert.equal(c.Replacement,'False');
  assert.match(c.Details[0].Target.BeforeValue,/^\(Truncated-Signature\):/);
  assert.match(c.Details[0].Target.AfterValue,/^\(Truncated-Signature\):/);
  assert.notEqual(c.Details[0].Target.BeforeValue,c.Details[0].Target.AfterValue);
 }
 for(const id of ['AdaptiveGatewayUrl','AdaptiveWorkerTask']){
  assert.deepEqual(target.Resources[id],baseline.Resources[id]);
  const c=standard.Changes.find((v:any)=>v.ResourceChange.LogicalResourceId===id).ResourceChange;
  assert.equal(c.Replacement,'Conditional');assert.equal(c.Details[0].Evaluation,'Dynamic');
 }
});
test('retention-only local proposal preserves every property, output, resource and published-host pin',()=>{
 const before=structuredClone(target),r=retainAdaptiveGatewayUrl(target,hash(target));assert.deepEqual(target,before);
 assert.equal(r.template.Resources.AdaptiveGatewayUrl.DeletionPolicy,'Retain');
 assert.equal(r.template.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy,'Retain');
 const reverted=structuredClone(r.template);delete reverted.Resources.AdaptiveGatewayUrl.DeletionPolicy;delete reverted.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy;
 assert.deepEqual(reverted,target);assert.equal(r.executeAuthorized,false);assert.equal(r.launchAuthorized,false);
});
for(const kind of ['hash','url','qualifier','taskRetention','gatewayConcurrency','duplicate'])test('retention proposal rejects '+kind,()=>{
 const t=structuredClone(target);
 if(kind==='url')t.Resources.AdaptiveGatewayUrl.Properties.TargetFunctionArn='literal';
 if(kind==='qualifier')t.Resources.AdaptiveGatewayUrl.Properties.Qualifier='other';
 if(kind==='taskRetention')delete t.Resources.AdaptiveWorkerTask.UpdateReplacePolicy;
 if(kind==='gatewayConcurrency')t.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions=1;
 if(kind==='duplicate')t.Resources.AdaptiveGatewayUrl.DeletionPolicy='Retain';
 assert.throws(()=>retainAdaptiveGatewayUrl(t,kind==='hash'?'sha256:bad':hash(t)));
});
test('supplementary reader has no write calls and does not strip JSONata strings or coerce scalar types',()=>{
 const source=readFileSync(resolve(__dirname,'../scripts/inspect-adaptive-host-change-views.ts'),'utf8');
 const list=source.match(/const allowed=new Set\(\[([\s\S]*?)\]\);/)![1].match(/'[^']+'/g)!.map(v=>v.slice(1,-1));
 assert.deepEqual(list,['sts:get-caller-identity','sts:assume-role','cloudformation:describe-change-set','stepfunctions:describe-state-machine']);
 assert(source.includes("'--no-include-property-values'"));assert(source.includes("'--include-property-values'"));
 assert(source.includes('beforeType:typeof a,afterType:typeof b'));assert(source.includes("AWS_MAX_ATTEMPTS:'1'"));
});
