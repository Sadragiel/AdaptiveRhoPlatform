import test from 'node:test';import assert from 'node:assert/strict';
import {foundationImagePins,reviewFoundationChangeSet,inspectFoundationManifest} from '../lib/adaptive-foundation-release.js';
import {adaptiveFoundationResources} from '../lib/adaptive-foundation-template.js';
const target={Resources:adaptiveFoundationResources('000000000000',{host:foundationImagePins.host.platform,worker:foundationImagePins.worker.platform})};
const valid=()=>({Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:Object.entries(target.Resources).map(([LogicalResourceId,r])=>({ResourceChange:{LogicalResourceId,ResourceType:r.Type,Action:'Add'}}))});
test('foundation change set accepts exactly the ten frozen resource types as additions',()=>{assert.equal(reviewFoundationChangeSet(valid(),target).length,10);});
const mutations:Record<string,(c:any)=>void>={modify:c=>{c.Changes[0].ResourceChange.Action='Modify';},remove:c=>{c.Changes.pop();},extra:c=>{c.Changes.push(c.Changes[0]);},replace:c=>{c.Changes[0].ResourceChange.Replacement='True';},wrongType:c=>{c.Changes[0].ResourceChange.ResourceType='AWS::ECS::Service';},notReady:c=>{c.Status='CREATE_IN_PROGRESS';},executed:c=>{c.ExecutionStatus='EXECUTE_COMPLETE';},pagination:c=>{c.NextToken='remaining';},nested:c=>{c.IncludeNestedStacks=true;}};
for(const [name,mutate]of Object.entries(mutations))test('foundation change set rejects '+name,()=>{const c=valid();mutate(c);assert.throws(()=>reviewFoundationChangeSet(c,target));});
test('image index is never substituted for deployable platform digest',()=>{for(const p of Object.values(foundationImagePins))assert.notEqual(p.index,p.platform);assert.throws(()=>inspectFoundationManifest('host','{}','{}'));});
