import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {acyclicWorkflowVolumeV2} from '../lib/scientific-workflow-volume-v2.js';
const folder=resolve(__dirname,'../../artifacts/step14b/launch-b1-edfd6de3-61a9-4ce8-9cce-96f822fb6e9e');
test('recorded parent has fifteen-state path, eight gate calls and six dispatcher calls at most',()=>{
 const t=JSON.parse(readFileSync(resolve(folder,'ControlPlane.redacted.json'),'utf8'));
 const join=t.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString['Fn::Join'];
 assert.equal(join[0],'');const fragments=join[1].map((x:any)=>typeof x==='string'?x:'gate-fixture');
 const result=acyclicWorkflowVolumeV2(JSON.parse(fragments.join('')));
 assert.equal(result.stateEntries,15);assert.equal(result.tasks['arn:aws:states:::lambda:invoke'],8);
 assert.equal(result.tasks['arn:aws:states:::lambda:invoke.waitForTaskToken'],6);
});
test('recorded companion has at most four states and one reservation/invocation per execution',()=>{
 const t=JSON.parse(readFileSync(resolve(folder,'ExecutionPlane.redacted.json'),'utf8'));
 const r=acyclicWorkflowVolumeV2(t.Resources.ScientificV2FinalizerCompanion.Properties.Definition);
 assert.equal(r.stateEntries,4);assert.equal(r.tasks['arn:aws:states:::lambda:invoke'],1);
 assert.equal(r.tasks['arn:aws:states:::aws-sdk:dynamodb:transactWriteItems'],1);
});
test('cycles/retries/missing targets are not silently assigned finite cost',()=>{
 for(const s of [{Type:'Pass',Next:'A'},{Type:'Task',Resource:'x',Retry:[],End:true},{Type:'Pass',Next:'missing'}])assert.throws(()=>acyclicWorkflowVolumeV2({StartAt:'A',States:{A:s}}));
});
