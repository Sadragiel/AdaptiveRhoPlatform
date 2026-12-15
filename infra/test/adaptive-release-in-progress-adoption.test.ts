import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceReleaseTransaction,releaseHash,validateReleaseInProgressAdoption,
  type ReleaseEvidence,type ReleaseInProgressAdoption,type ReleaseIntent,type ReleaseJournal,type ReleaseTransactionPlan,type ReleaseTransactionPorts} from '../lib/adaptive-release-transaction.js';
import {adaptiveReleaseChangeSetName,adaptiveReleaseTemplateKey,createAdaptiveCfnReleasePorts} from '../scripts/support/adaptive-release-cfn-transport.js';

const stack='AdaptiveRhoPlatform-dev-ExecutionPlane' as const;
function fixture(){
 const prior:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-iam',stack,
  approvalId:'EXPIRED-UPSTREAM-IAM',issuedAt:100,expiresAt:200,inputHash:releaseHash('input'),templateHash:releaseHash('after'),
  baselineHash:releaseHash('before'),otherStackHash:releaseHash('control'),reviewedEffectsHash:releaseHash('effects'),
  dependencyReceipts:{'upstream-workflows':releaseHash('upstream-workflows-complete')}};
 const plan:ReleaseTransactionPlan={...prior,approvalId:'RENEWED-UPSTREAM-IAM',issuedAt:300,expiresAt:500};
 const publicationIntent:ReleaseIntent={operation:'publish-template',planHash:releaseHash(prior),previousHash:prior.templateHash},
  publicationAck:ReleaseEvidence={intentHash:releaseHash(publicationIntent),proofHash:releaseHash('object-proof'),identityHash:releaseHash('object-identity')},
  createChangeSetIntent:ReleaseIntent={operation:'create-change-set',planHash:releaseHash(prior),previousHash:releaseHash(publicationAck)},
  createChangeSetAck:ReleaseEvidence={intentHash:releaseHash(createChangeSetIntent),proofHash:releaseHash('change-proof'),identityHash:releaseHash('change-identity')},
  pins={priorPlanHash:releaseHash(prior),publicationIntentHash:releaseHash(publicationIntent),publicationAckHash:releaseHash(publicationAck),
   createChangeSetIntentHash:releaseHash(createChangeSetIntent),createChangeSetAckHash:releaseHash(createChangeSetAck),
   changeSetName:'step14b-upstream-iam-'+releaseHash(prior).slice(7,39),changeSetIdentityHash:createChangeSetAck.identityHash},
  adoption:ReleaseInProgressAdoption={schemaVersion:'14B.in-progress-release-adoption.1',phase:'upstream-iam',priorPlan:prior,
   publicationIntent,publicationAck,createChangeSetIntent,createChangeSetAck,pins},records=new Map<string,any>(),calls:string[]=[],clock={now:350},pending={value:false};
 records.set('upstream-workflows/complete','upstream-workflows-complete');
 const journal:ReleaseJournal={get:key=>records.get(key),putExclusive:(key,value)=>{assert(!records.has(key));records.set(key,structuredClone(value));}};
 const ports:ReleaseTransactionPorts={now:()=>clock.now,inspect:async p=>{calls.push('inspect');return{at:clock.now,region:'us-east-1',nonRoot:true,permissionsVerified:true,
   stack:p.stack,stackHash:p.baselineHash,otherStackHash:p.otherStackHash,stackStatus:'UPDATE_COMPLETE',otherStackStatus:'UPDATE_COMPLETE',inspectedTasksIdle:true,inspectedWorkflowsIdle:true};},
  publishTemplate:async()=>{calls.push('PUBLISH-WRITE');throw Error('must not publish');},reconcileTemplate:async()=>{throw Error('must not reconcile as a renewed write');},
  createChangeSet:async()=>{calls.push('CREATE-WRITE');throw Error('must not create');},reconcileChangeSet:async()=>{throw Error('must not reconcile as a renewed write');},
  inspectAdoptedInProgress:async(_p,a)=>{calls.push('inspect-adoption');assert.deepEqual(a,adoption);return{publication:publicationAck,changeSet:createChangeSetAck};},
  reviewChangeSet:async(p,c,a)=>{calls.push('review');assert.deepEqual(c,createChangeSetAck);assert.deepEqual(a,adoption);return{at:clock.now,templateHash:p.templateHash,
   baselineHash:p.baselineHash,otherStackHash:p.otherStackHash,reviewedEffectsHash:p.reviewedEffectsHash,standardHash:releaseHash('standard'),detailedHash:releaseHash('detailed'),
   changeSetIdentityHash:c.identityHash,standardAndDetailedAccepted:true,available:true};},
  executeChangeSet:async(_p,_c,_i,a)=>{calls.push('execute');assert.deepEqual(a,adoption);},
  readCompletion:async p=>{calls.push('completion');return pending.value?null:{at:clock.now,templateHash:p.templateHash,otherStackHash:p.otherStackHash,planHash:releaseHash(p),
   qualifiedReadbackHash:releaseHash('qualified'),retainedResourceReadbackHash:releaseHash('retained'),activeResourcesAbsent:true,stackStatus:'UPDATE_COMPLETE'};}};
 return{prior,plan,adoption,records,calls,clock,pending,journal,ports};
}

test('renewed transaction adopts exact publication/create receipts and performs only execute write',async()=>{
 const f=fixture(),result=await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan),f.adoption);
 assert.equal(result.status,'complete');assert.equal(result.awsWrites,1);assert(f.calls.includes('inspect-adoption'));assert(f.calls.includes('execute'));
 assert(!f.calls.includes('PUBLISH-WRITE')&&!f.calls.includes('CREATE-WRITE'));
 assert(!f.records.has('upstream-iam/publish-template-intent')&&!f.records.has('upstream-iam/create-change-set-intent'));
 assert.deepEqual(f.records.get('upstream-iam/in-progress-adoption'),f.adoption);
});

test('pending adopted execution resumes read-only without requiring the consumed change set',async()=>{
 const f=fixture();f.pending.value=true;assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan),f.adoption)).status,'pending-readback');
 assert.equal(f.calls.filter(x=>x==='inspect-adoption').length,1);f.calls.length=0;f.pending.value=false;f.clock.now=700;
 assert.equal((await advanceReleaseTransaction(f.plan,f.journal,f.ports,'reconcile',undefined,f.adoption)).status,'complete');
 assert.deepEqual(f.calls,['completion']);
});

test('adoption refuses every changed identity, receipt, plan field and validity relation before cloud inspection',async()=>{
 const changes=[
  (a:any)=>a.priorPlan.templateHash=releaseHash('changed'),
  (a:any)=>a.publicationAck.proofHash=releaseHash('changed'),
  (a:any)=>a.createChangeSetIntent.previousHash=releaseHash('changed'),
  (a:any)=>a.pins.changeSetName='step14b-upstream-iam-'+'0'.repeat(32),
  (a:any)=>a.pins.changeSetIdentityHash=releaseHash('changed'),
  (a:any)=>a.priorPlan.expiresAt=400,
  (a:any)=>a.phase='validator',
 ];
 for(const change of changes){const f=fixture(),a:any=structuredClone(f.adoption);change(a);assert.throws(()=>validateReleaseInProgressAdoption(f.plan,a));
  await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,f.ports,'execute',releaseHash(f.plan),a));assert(!f.calls.includes('inspect-adoption'));assert(!f.calls.includes('execute'));}
});

test('review-only upstream activation adoption permits only the pinned reviewer hash transition',()=>{
 const prior:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',phase:'upstream-activation',stack,
  approvalId:'EXPIRED-UPSTREAM-ACTIVATION',issuedAt:100,expiresAt:200,inputHash:releaseHash('activation-input'),templateHash:releaseHash('activation-after'),
  baselineHash:releaseHash('activation-before'),otherStackHash:releaseHash('control-after-parent'),reviewedEffectsHash:releaseHash('old-review'),
  dependencyReceipts:{'parent-cutover':releaseHash('parent-complete')}};
 const plan:ReleaseTransactionPlan={...prior,approvalId:'RENEWED-UPSTREAM-ACTIVATION',issuedAt:300,expiresAt:500,reviewedEffectsHash:releaseHash('new-review')},
  publicationIntent:ReleaseIntent={operation:'publish-template',planHash:releaseHash(prior),previousHash:prior.templateHash},
  publicationAck:ReleaseEvidence={intentHash:releaseHash(publicationIntent),proofHash:releaseHash('activation-object-proof'),identityHash:releaseHash('activation-object-identity')},
  createChangeSetIntent:ReleaseIntent={operation:'create-change-set',planHash:releaseHash(prior),previousHash:releaseHash(publicationAck)},
  createChangeSetAck:ReleaseEvidence={intentHash:releaseHash(createChangeSetIntent),proofHash:releaseHash('activation-change-proof'),identityHash:releaseHash('activation-change-identity')},
  pins={priorPlanHash:releaseHash(prior),publicationIntentHash:releaseHash(publicationIntent),publicationAckHash:releaseHash(publicationAck),
   createChangeSetIntentHash:releaseHash(createChangeSetIntent),createChangeSetAckHash:releaseHash(createChangeSetAck),
   changeSetName:'step14b-upstream-activation-'+releaseHash(prior).slice(7,39),changeSetIdentityHash:createChangeSetAck.identityHash},
  adoption:ReleaseInProgressAdoption={schemaVersion:'14B.review-only-in-progress-release-adoption.1',phase:'upstream-activation',priorPlan:prior,
   publicationIntent,publicationAck,createChangeSetIntent,createChangeSetAck,pins,reviewOnly:{diagnosticEvidenceHash:releaseHash('diagnostic'),
    priorReviewedEffectsHash:prior.reviewedEffectsHash,renewedReviewedEffectsHash:plan.reviewedEffectsHash}};
 assert.deepEqual(validateReleaseInProgressAdoption(plan,adoption),adoption);
 const changes=[(a:any)=>a.reviewOnly.diagnosticEvidenceHash='bad',(a:any)=>a.reviewOnly.priorReviewedEffectsHash=releaseHash('wrong'),
  (a:any)=>a.reviewOnly.renewedReviewedEffectsHash=releaseHash('wrong'),(a:any)=>a.priorPlan.templateHash=releaseHash('wrong'),
  (a:any)=>a.priorPlan.dependencyReceipts['parent-cutover']=releaseHash('wrong'),(a:any)=>a.phase='upstream-iam'];
 for(const change of changes){const changed:any=structuredClone(adoption);change(changed);assert.throws(()=>validateReleaseInProgressAdoption(plan,changed));}
 const unchanged={...plan,reviewedEffectsHash:prior.reviewedEffectsHash};assert.throws(()=>validateReleaseInProgressAdoption(unchanged,adoption));
});

test('adoption refuses a missing inspector and changed durable adoption on cold resume',async()=>{
 const f=fixture(),ports={...f.ports,inspectAdoptedInProgress:undefined};
 await assert.rejects(advanceReleaseTransaction(f.plan,f.journal,ports,'execute',releaseHash(f.plan),f.adoption),/cannot inspect/);
 const g=fixture();g.pending.value=true;await advanceReleaseTransaction(g.plan,g.journal,g.ports,'execute',releaseHash(g.plan),g.adoption);
 const changed=structuredClone(g.adoption);changed.pins.publicationAckHash=releaseHash('changed');g.pending.value=false;
 await assert.rejects(advanceReleaseTransaction(g.plan,g.journal,g.ports,'reconcile',undefined,changed));assert(!g.calls.includes('PUBLISH-WRITE'));
});

test('CloudFormation transport proves the exact old object and AVAILABLE change set without writes',async()=>{
 const account='000000000000',before={Resources:{}},other={Resources:{}},after={Resources:{Proof:{Type:'AWS::Logs::LogGroup'}}},input={frozen:true},
  effects={modified:[],added:['Proof'],retainedReplacements:[],optionalRetainedReplacements:[]},prior:ReleaseTransactionPlan={schemaVersion:'14B.adaptive-release-transaction.1',
   phase:'upstream-iam',stack,approvalId:'EXPIRED-CFN-ADOPTION',issuedAt:100,expiresAt:200,inputHash:releaseHash(input),templateHash:releaseHash(after),
   baselineHash:releaseHash(before),otherStackHash:releaseHash(other),reviewedEffectsHash:releaseHash(effects),dependencyReceipts:{'upstream-workflows':releaseHash('dependency')}},
  plan={...prior,approvalId:'RENEWED-CFN-ADOPTION',issuedAt:300,expiresAt:500},priorHash=releaseHash(prior),bucket=`cdk-hnb659fds-assets-${account}-us-east-1`,
  key=adaptiveReleaseTemplateKey(prior),version='immutable-version',checksum=Buffer.from(plan.templateHash.slice(7),'hex').toString('base64'),bytes=Buffer.from(JSON.stringify(after)),
  publicationIntent:ReleaseIntent={operation:'publish-template',planHash:priorHash,previousHash:prior.templateHash},
  publicationAck:ReleaseEvidence={intentHash:releaseHash(publicationIntent),identityHash:releaseHash({bucket,key,version}),
   proofHash:releaseHash({bucket,key,version,checksum,bytes:bytes.length,templateHash:plan.templateHash})},
  createChangeSetIntent:ReleaseIntent={operation:'create-change-set',planHash:priorHash,previousHash:releaseHash(publicationAck)},name=adaptiveReleaseChangeSetName(prior),
  stackId=`arn:aws:cloudformation:us-east-1:${account}:stack/${stack}/synthetic`,changeSet=`arn:aws:cloudformation:us-east-1:${account}:changeSet/${name}/synthetic`,
  description='Adaptive release '+priorHash,createChangeSetAck:ReleaseEvidence={intentHash:releaseHash(createChangeSetIntent),identityHash:releaseHash({changeSet,stack:stackId}),
   proofHash:releaseHash({changeSet,stack:stackId,description})},adoption:ReleaseInProgressAdoption={schemaVersion:'14B.in-progress-release-adoption.1',phase:'upstream-iam',priorPlan:prior,
   publicationIntent,publicationAck,createChangeSetIntent,createChangeSetAck,pins:{priorPlanHash:priorHash,publicationIntentHash:releaseHash(publicationIntent),
    publicationAckHash:releaseHash(publicationAck),createChangeSetIntentHash:releaseHash(createChangeSetIntent),createChangeSetAckHash:releaseHash(createChangeSetAck),
    changeSetName:name,changeSetIdentityHash:createChangeSetAck.identityHash}},calls:string[]=[];
 const call=async(operation:string,request:any)=>{calls.push(operation);assert(!['s3:put-object','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(operation));
  if(operation==='s3:get-object')return{VersionId:version,ChecksumSHA256:checksum,ContentLength:bytes.length,Body:bytes,ServerSideEncryption:'aws:kms'};
  if(operation==='cloudformation:describe-change-set'){assert.equal(request.ChangeSetName,request.IncludePropertyValues?changeSet:name);return{ChangeSetName:name,ChangeSetId:changeSet,
   StackName:stack,StackId:stackId,Description:description,CreationTime:new Date(150000).toISOString(),Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Changes:[]};}
  if(operation==='cloudformation:get-template')return{TemplateBody:JSON.stringify(after)};throw Error('unexpected '+operation);};
 let reviewed=0;const ports=createAdaptiveCfnReleasePorts({account,plan,before,other,after,beforeInventory:{},otherInventory:{},input,effects},{call,now:()=>350,
  permissions:async()=>{throw Error('not used');},review:()=>{reviewed++;},readback:async()=>{throw Error('not used');},save:()=>{}}),observed=await ports.inspectAdoptedInProgress!(plan,adoption);
 assert.deepEqual(observed,{publication:publicationAck,changeSet:createChangeSetAck});
 const preview=await ports.reviewChangeSet(plan,createChangeSetAck,adoption);assert(preview?.available);assert.equal(reviewed,1);
 assert.equal(calls.filter(x=>x==='s3:get-object').length,2);assert.equal(calls.filter(x=>x==='cloudformation:describe-change-set').length,3);
});
