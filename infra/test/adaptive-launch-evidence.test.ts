import test from 'node:test';
import assert from 'node:assert/strict';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {encode,hash,digest} from './fixtures/adaptive-admission.js';
import {adaptiveLaunchServiceVolume,verifyAdaptiveLaunchEvidence,type AdaptiveServiceReview} from '../lib/adaptive-launch-evidence.js';
import {adaptiveLaunchDeploymentCapsule,bindAdaptiveLaunchCapsule} from '../lib/adaptive-launch-capsule.js';
import {inspectScientificCycleCostV2,type ScientificCycleCostReviewV2} from '../lib/scientific-budget-evidence-v2.js';
const base=launchFixture();
async function fixture(){
 const e=structuredClone((await base).envelope),now=e.financial.observedAt,installed={hostCodeHash:hash('LOCAL_HOST'),hostRuntimeManifestHash:hash('LOCAL_RUNTIME')};
 const response=(dev:boolean)=>({Budget:{BudgetName:dev?'adaptive-rho-dev-monthly-5usd':'AdaptiveRhoPlatform-Monthly-20USD',BudgetType:'COST',TimeUnit:'MONTHLY',
  BudgetLimit:{Unit:'USD',Amount:dev?'15':'20'},CostFilters:dev?{TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']}:{},
  LastUpdatedTime:new Date(now*1000).toISOString(),TimePeriod:{Start:new Date(0).toISOString(),End:new Date(2678400000).toISOString()},CalculatedSpend:{ActualSpend:{Unit:'USD',Amount:'0'}}}});
 const financial={schemaVersion:'14B.adaptive-financial-evidence.1',observedAt:now,account:response(false),dev:response(true)},floor={controller:30,gateway:15,watchdog:55,completion:120,admission:120};
 for(const name of Object.keys(floor) as (keyof typeof floor)[]){e.budget.lambdas[name].memoryMiB=512;e.budget.lambdas[name].timeoutSeconds=floor[name];}
 e.financial.evidenceHash=hash(financial);
 const review:AdaptiveServiceReview={schemaVersion:'14B.adaptive-service-review.1',kind:'operational-allowances-not-invoice-ceiling',parentCampaign:e.profile.parentCampaign,
  adaptiveCampaign:e.profile.adaptiveCampaign,configurationHash:e.configurationHash,registryProfileHash:hash(e.profile),...installed,budgetHash:hash(e.budget),ratesEvidenceHash:e.budget.evidenceHash,
  controllerWorkflowHash:e.controllerWorkflowHash,invokerArn:e.invokerArn,completionFunctionArn:e.completionFunctionArn,deployedLambdaProfiles:structuredClone(e.budget.lambdas),
  volume:adaptiveLaunchServiceVolume(e),otherServices:structuredClone(e.budget.otherServices),observedAt:now,expiresAt:e.financial.expiresAt};
 e.financial.serviceBoundsHash=hash(review);
 const run=()=>verifyAdaptiveLaunchEvidence(e,encode(financial),encode(review),installed,now);
 return{e,review,financial,installed,now,run};
}
test('review binds fresh budget, real host sizes, exact source and full worker HTTP inventory',async()=>{
 const t=await fixture(),r=t.run();assert.equal(r.volume.calls.gateway,560);assert.equal(r.volume.readinessProbesPerLaunch,13);
 assert.equal(r.volume.startControllerAttempts,1);assert.equal(r.launchAuthorized,false);assert.equal(r.invoiceCeilingGuaranteed,false);
 assert.ok(r.limitations.length>=3);assert.equal(r.volume.distinguishedPoints.maximumPutAttempts,r.volume.distinguishedPoints.maximumSubmittedRecords*3);
});
for(const kind of ['pin','code','runtime','cost','stale','scope','memory','timeout','gateway','volume','other','mode','extra'] as const)test('launch evidence refuses '+kind,async()=>{
 const t=await fixture();
 if(kind==='pin')t.e.financial.evidenceHash=hash('wrong');if(kind==='code')t.installed.hostCodeHash=hash('changed');if(kind==='runtime')t.installed.hostRuntimeManifestHash=hash('changed');
 if(kind==='cost')t.financial.account.Budget.CalculatedSpend.ActualSpend.Amount='20';if(kind==='stale')t.financial.account.Budget.LastUpdatedTime=new Date(-43200000).toISOString();
 if(kind==='scope')t.review.registryProfileHash=hash('other');if(kind==='memory'){t.e.budget.lambdas.gateway.memoryMiB=128;t.review.deployedLambdaProfiles.gateway.memoryMiB=128;t.review.budgetHash=hash(t.e.budget);}
 if(kind==='timeout'){t.e.budget.lambdas.admission.timeoutSeconds=1;t.review.deployedLambdaProfiles.admission.timeoutSeconds=1;t.review.budgetHash=hash(t.e.budget);}
 if(kind==='gateway'){t.e.budget.lambdas.gateway.calls--;t.review.deployedLambdaProfiles.gateway.calls--;t.review.budgetHash=hash(t.e.budget);}
 if(kind==='volume')t.review.volume.startControllerAttempts=2;if(kind==='other')t.review.otherServices.kms=0;
 if(kind==='mode')(t.review as any).kind='hard-cap';if(kind==='extra')(t.review as any).grantAuthority=true;
 if(kind!=='pin')t.e.financial.evidenceHash=hash(t.financial);t.e.financial.serviceBoundsHash=hash(t.review);
 assert.throws(t.run);
});
test('evidence exact bytes, not equivalent whitespace, and no near-expiry/future shortcuts',async()=>{
 const t=await fixture();assert.throws(()=>verifyAdaptiveLaunchEvidence(t.e,JSON.stringify(t.financial,null,2),encode(t.review),t.installed,t.now));
 assert.throws(()=>verifyAdaptiveLaunchEvidence(t.e,encode(t.financial),encode(t.review),t.installed,t.e.financial.expiresAt));
 assert.throws(()=>verifyAdaptiveLaunchEvidence(t.e,encode(t.financial),encode(t.review),t.installed,t.now-1));
 assert.notEqual(digest(encode(t.financial)),hash('permission'));
});

test('explicit cycle review accepts reporting lag but preserves identity, current window and every spending ceiling',async()=>{
 const t=await fixture(),campaignId='v2-adaptive-e2e-20261201230000';
 t.e.profile.parentCampaign=campaignId;t.review.parentCampaign=campaignId;t.review.registryProfileHash=hash(t.e.profile);
 for(const item of [t.financial.account,t.financial.dev]){
  item.Budget.LastUpdatedTime=new Date((t.now-19*3600)*1000).toISOString();
 }
 t.e.financial.serviceBoundsHash=hash(t.review);t.e.financial.evidenceHash=hash(t.financial);
 assert.throws(t.run,/stale or future budget evidence/);
 const cycleReview:ScientificCycleCostReviewV2={
  schemaVersion:'14B.scientific-cycle-cost-review.1',campaignId,month:new Date(t.now*1000).toISOString().slice(0,7),
  taskCeilingMicroUsd:6_000_000,priorCommittedMicroUsd:3_657_960,priorUnreportedMicroUsd:3_657_960,operationalAllowanceMicroUsd:1_000_000,
  accountBaselineMicroUsd:4_710_000,devBaselineMicroUsd:3_652_000,accountBackgroundMicroUsd:4_000_000,
 };
 const financial={...t.financial,schemaVersion:'14B.adaptive-financial-evidence.2',cycleReview};
 t.e.financial.evidenceHash=hash(financial);
 assert.equal(verifyAdaptiveLaunchEvidence(t.e,encode(financial),encode(t.review),t.installed,t.now).launchAuthorized,false);
 assert.throws(()=>verifyAdaptiveLaunchEvidence(t.e,encode(financial),encode(t.review),t.installed,t.e.financial.expiresAt));
 const assess=(c=cycleReview)=>inspectScientificCycleCostV2(c,financial.account,financial.dev,campaignId,t.now,956240);
 assert.equal(assess().taskTotalMicroUsd,5_614_200);
 assert.equal(assess().devBufferedMicroUsd,9_266_200);
 assert.equal(assess().accountBufferedMicroUsd,14_324_200);
 assert.equal(assess({...cycleReview,priorUnreportedMicroUsd:0}).devBufferedMicroUsd,5_608_240);
 assert.throws(()=>assess({...cycleReview,taskCeilingMicroUsd:5_000_000}),/task spending margin/);
 assert.throws(()=>assess({...cycleReview,accountBaselineMicroUsd:14_000_000}),/AWS spending margin/);
 assert.throws(()=>assess({...cycleReview,devBaselineMicroUsd:10_000_000}),/AWS spending margin/);
 assert.throws(()=>assess({...cycleReview,campaignId:'v2-adaptive-e2e-20261201200000'}),/invalid reviewed/);
 const currentDev=financial.dev.Budget;
 const amended={...financial,cycleReview:{...cycleReview,schemaVersion:'14B.scientific-cycle-cost-review.2'},
  dev:{Budget:{...currentDev,BudgetLimit:{...currentDev.BudgetLimit,Amount:'15.12'},
   CalculatedSpend:{...currentDev.CalculatedSpend,ForecastedSpend:{Amount:'8.541',Unit:'USD'}}}}};
 t.e.financial.evidenceHash=hash(amended);
 assert.equal(verifyAdaptiveLaunchEvidence(t.e,encode(amended),encode(t.review),t.installed,t.now).launchAuthorized,false);
 financial.account.Budget.LastUpdatedTime=new Date((t.now+1)*1000).toISOString();
 assert.throws(()=>assess(),/future budget evidence/);
});

test('DP attempt bound covers adaptive growth beyond initial RestartLimit',async()=>{
 const t=await fixture(),expected=adaptiveLaunchServiceVolume(t.e).distinguishedPoints;
 t.e.specification.initial.restartLimit=1;
 assert.deepEqual(adaptiveLaunchServiceVolume(t.e).distinguishedPoints,expected);
});

test('version-free capsule materializes into FULL evidence checks, not an authorization shortcut',async()=>{
 const t=await fixture(),{invokerArn,...e}=structuredClone(t.e),{invokerArn:_unused,...review}=structuredClone(t.review);
 e.financial.serviceBoundsHash=hash(review);
 const capsule=adaptiveLaunchDeploymentCapsule(e,encode(t.financial),encode(review)),bound=bindAdaptiveLaunchCapsule(encode(capsule),{invokedFunctionArn:invokerArn,functionVersion:'1'});
 const r=verifyAdaptiveLaunchEvidence(bound.envelope,bound.financialEvidence,bound.serviceReview,t.installed,t.now);
 assert.equal(r.launchAuthorized,false);assert.equal(r.invoiceCeilingGuaranteed,false);
 assert.throws(()=>verifyAdaptiveLaunchEvidence(bound.envelope,bound.financialEvidence,bound.serviceReview,{...t.installed,hostCodeHash:hash('other')},t.now));
 assert.throws(()=>verifyAdaptiveLaunchEvidence(bound.envelope,bound.financialEvidence,bound.serviceReview,t.installed,t.e.financial.expiresAt));
 const forged=JSON.parse(bound.serviceReview);forged.invokerArn=invokerArn.replace(/:1$/,':9');
 assert.throws(()=>verifyAdaptiveLaunchEvidence(bound.envelope,bound.financialEvidence,encode(forged),t.installed,t.now));
});
