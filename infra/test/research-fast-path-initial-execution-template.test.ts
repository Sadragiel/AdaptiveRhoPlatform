import assert from 'node:assert/strict';
import test from 'node:test';
import {assertInitialExecutionTemplateChain} from '../lib/research-fast-path-initial-execution-template.js';

const chain=()=>({
 corePlan:{beforeTemplateHash:'suffix',afterTemplateHash:'core'},
 coreReceipt:{stage:'adaptive-core',templateHash:'core'},
 launchPlan:{beforeTemplateHash:'core',afterTemplateHash:'launch'},
 launchReceipt:{stage:'adaptive-launch',templateHash:'launch'},
});

test('continuation accepts the live scientific suffix or its reviewed post-static adaptive deployments',()=>{
 assertInitialExecutionTemplateChain('suffix','suffix',()=>assert.fail('no later operation needed'));
 assertInitialExecutionTemplateChain('launch','suffix',chain);
});

test('continuation rejects a detached or mismatched post-static deployment',()=>{
 assert.throws(()=>assertInitialExecutionTemplateChain('stale','suffix',chain),/live execution template/);
 const detached=chain();
 detached.corePlan.beforeTemplateHash='other';
 assert.throws(()=>assertInitialExecutionTemplateChain('launch','suffix',()=>detached),/core baseline/);
 const mixed=chain();
 mixed.launchPlan.beforeTemplateHash='other';
 assert.throws(()=>assertInitialExecutionTemplateChain('launch','suffix',()=>mixed),/did not descend/);
 const tampered=chain();
 tampered.launchPlan.afterTemplateHash='other';
 assert.throws(()=>assertInitialExecutionTemplateChain('launch','suffix',()=>tampered),/differs from its reviewed template/);
});

test('a reviewed recovery core can continue the same scientific suffix',()=>{
 const recovered=chain();
 recovered.coreReceipt.stage='adaptive-core-recovery';
 assertInitialExecutionTemplateChain('launch','suffix',()=>recovered);
});
