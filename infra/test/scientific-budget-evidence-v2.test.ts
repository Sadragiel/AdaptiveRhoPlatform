import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {inspectScientificBudgetEvidenceV2 as inspect,inspectScientificCycleCostV2,type ScientificCycleCostReviewV2} from '../lib/scientific-budget-evidence-v2.js';
const dir=resolve(__dirname,'../../artifacts/step14b/budget-readiness-6126d8b1-8f2a-429f-8c49-36233da9c7e6');
const load=(name:string)=>JSON.parse(readFileSync(resolve(dir,name+'.json'),'utf8'));
const account=()=>load('AdaptiveRhoPlatform-Monthly-20USD');
const dev=()=>{const value=load('adaptive-rho-dev-monthly-5usd');value.Budget.BudgetLimit.Amount='15';return value;};
const now=Math.floor(Date.parse(JSON.parse(readFileSync(resolve(dir,'complete.json'),'utf8')).observedAt)/1000);
test('recorded account and dev evidence preserve separate scopes and absent forecast',()=>{
 const a=inspect(account(),'account',now),d=inspect(dev(),'dev',now);
 assert.equal(a.actualMicroUsd,129000);assert.equal(d.actualMicroUsd,44000);
 assert.equal(a.forecastMicroUsd,155000);assert.equal(d.forecastMicroUsd,null);
 assert.equal(d.limitMicroUsd,15000000);
 assert.equal(a.includesCredits,true);assert.equal(d.scopeIsTagFiltered,true);assert.equal(a.launchAuthorized,false);
});
test('missing amounts, wrong currency, changed filters and limits are rejected',()=>{
 for(const change of [(b:any)=>{delete b.CalculatedSpend.ActualSpend;},(b:any)=>{b.BudgetLimit.Amount='21';},
  (b:any)=>{b.CalculatedSpend.ActualSpend.Unit='EUR';},(b:any)=>{b.CostFilters={Service:['AmazonS3']};},
  (b:any)=>{b.TimeUnit='DAILY';},(b:any)=>{b.CalculatedSpend.ActualSpend.Amount='1e3';},(b:any)=>{delete b.TimePeriod.Start;}]){
  const r=account();change(r.Budget);assert.throws(()=>inspect(r,'account',now));
 }
});
test('old and future update timestamps never become fresh merely by fetching again',()=>{
 const r=account();assert.throws(()=>inspect(r,'account',now+86400));
 r.Budget.LastUpdatedTime=new Date((now+1)*1000).toISOString();assert.throws(()=>inspect(r,'account',now));
});
test('explicit24h proposal does not silently replace default6h or permit unbounded ages',()=>{
 const r=account();r.Budget.LastUpdatedTime=new Date((now-21601)*1000).toISOString();
 assert.throws(()=>inspect(r,'account',now));
 assert.equal(inspect(r,'account',now,43200).maximumAgeSeconds,43200);
 r.Budget.LastUpdatedTime=new Date((now-43201)*1000).toISOString();
 assert.throws(()=>inspect(r,'account',now,43200));
 assert.equal(inspect(r,'account',now,86400).maximumAgeSeconds,86400);
 r.Budget.LastUpdatedTime=new Date((now-86401)*1000).toISOString();assert.throws(()=>inspect(r,'account',now,86400));
 assert.throws(()=>inspect(r,'account',now,86401 as any));
});
test('amended cycle enforces the exact dev limit and waits for meaningful forecast evidence',()=>{
 const campaignId='v2-adaptive-e2e-20261203060000';
 const review:ScientificCycleCostReviewV2={schemaVersion:'14B.scientific-cycle-cost-review.2',
  campaignId,month:new Date(now*1000).toISOString().slice(0,7),taskCeilingMicroUsd:9000000,
  priorCommittedMicroUsd:4614200,priorUnreportedMicroUsd:4614200,operationalAllowanceMicroUsd:1000000,
  accountBaselineMicroUsd:4710000,devBaselineMicroUsd:3652000,accountBackgroundMicroUsd:4000000};
 const snapshot=dev(),result=()=>inspectScientificCycleCostV2(review,account(),snapshot,campaignId,now,956240);
 assert.throws(result,/budget limit changed/);
 snapshot.Budget.BudgetLimit.Amount='15.12';assert.throws(result,/forecast unavailable/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend={Unit:'USD',Amount:'0'};assert.throws(result,/forecast unavailable/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='8.54956';
 assert.equal(result().devBufferedMicroUsd,15120000);assert.equal(result().taskTotalMicroUsd,6570440);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.843';
 assert.throws(result,/AWS spending margin insufficient/);
 snapshot.Budget.BudgetLimit.Amount='15.13';
 assert.throws(result,/budget limit changed/);
 const latest={...review,schemaVersion:'14B.scientific-cycle-cost-review.3'} as const;
 const assessLatest=()=>inspectScientificCycleCostV2(latest,account(),snapshot,campaignId,now,956240);
 assert.throws(assessLatest,/budget limit changed/);
 snapshot.Budget.BudgetLimit.Amount='17.42';
 assert.equal(assessLatest().devBufferedMicroUsd,17413440);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.849561';
 assert.throws(assessLatest,/AWS spending margin insufficient/);
});

test('18.37 dev amendment keeps accrued reservation and task and account ceilings',()=>{
 const campaignId='v2-adaptive-e2e-20261203143000';
 const review:ScientificCycleCostReviewV2={schemaVersion:'14B.scientific-cycle-cost-review.4',
  campaignId,month:new Date(now*1000).toISOString().slice(0,7),taskCeilingMicroUsd:9000000,
  priorCommittedMicroUsd:5570440,priorUnreportedMicroUsd:5570440,operationalAllowanceMicroUsd:1000000,
  accountBaselineMicroUsd:5855000,devBaselineMicroUsd:10843000,accountBackgroundMicroUsd:4000000};
 const snapshot=dev(),reported=account();
 const evaluate=(cost=review)=>inspectScientificCycleCostV2(cost,reported,snapshot,campaignId,now,956240);
 snapshot.Budget.BudgetLimit.Amount='17.42';
 assert.throws(evaluate,/budget limit changed/);
 snapshot.Budget.BudgetLimit.Amount='18.37';
 assert.throws(evaluate,/forecast unavailable/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend={Unit:'USD',Amount:'10.843'};
 const checked=evaluate();
 assert.equal(checked.devBufferedMicroUsd,18369680);
 assert.equal(checked.accountBufferedMicroUsd,17381680);
 assert.equal(checked.taskTotalMicroUsd,7526680);
 assert.throws(()=>evaluate({...review,taskCeilingMicroUsd:7526679}),/task spending margin insufficient/);
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='8.473321';
 assert.throws(evaluate,/AWS spending margin insufficient/);
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.855';
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.84332';
 assert.equal(evaluate().devBufferedMicroUsd,18370000);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.843321';
 assert.throws(evaluate,/AWS spending margin insufficient/);
});

test('19.33 dev amendment preserves ceilings and rejects one microUSD above cap',()=>{
 const campaignId='v2-adaptive-e2e-20261203160000';
 const review:ScientificCycleCostReviewV2={schemaVersion:'14B.scientific-cycle-cost-review.5',
  campaignId,month:new Date(now*1000).toISOString().slice(0,7),taskCeilingMicroUsd:9000000,
  priorCommittedMicroUsd:6526680,priorUnreportedMicroUsd:6526680,operationalAllowanceMicroUsd:1000000,
  accountBaselineMicroUsd:5855000,devBaselineMicroUsd:10843000,accountBackgroundMicroUsd:4000000};
 const snapshot=dev(),reported=account();
 const evaluate=(cost=review)=>inspectScientificCycleCostV2(cost,reported,snapshot,campaignId,now,956240);
 snapshot.Budget.BudgetLimit.Amount='18.37';assert.throws(evaluate,/budget limit changed/);
 snapshot.Budget.BudgetLimit.Amount='19.33';assert.throws(evaluate,/forecast unavailable/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend={Unit:'USD',Amount:'10.843'};
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.875';
 assert.equal(evaluate().devBufferedMicroUsd,19325920);
 assert.equal(evaluate().accountBufferedMicroUsd,18357920);
 assert.equal(evaluate().taskTotalMicroUsd,8482920);
 assert.throws(()=>evaluate({...review,taskCeilingMicroUsd:8482919}),/task spending margin insufficient/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.84708';
 assert.equal(evaluate().devBufferedMicroUsd,19330000);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.847081';
 assert.throws(evaluate,/AWS spending margin insufficient/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.843';
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='7.517081';
 assert.throws(evaluate,/AWS spending margin insufficient/);
});

test('20.29 dev review keeps exact account, task and dev boundaries',()=>{
 const campaignId='v2-adaptive-e2e-20261204010000';
 const review:ScientificCycleCostReviewV2={schemaVersion:'14B.scientific-cycle-cost-review.6',
  campaignId,month:new Date(now*1000).toISOString().slice(0,7),taskCeilingMicroUsd:9440000,
  priorCommittedMicroUsd:7482920,priorUnreportedMicroUsd:7482920,operationalAllowanceMicroUsd:1000000,
  accountBaselineMicroUsd:5855000,devBaselineMicroUsd:10843000,accountBackgroundMicroUsd:4000000};
 const snapshot=dev(),reported=account();
 snapshot.Budget.CalculatedSpend.ForecastedSpend={Unit:'USD',Amount:'10.843'};
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.875';
 const evaluate=(cost=review)=>inspectScientificCycleCostV2(cost,reported,snapshot,campaignId,now,956240);
 snapshot.Budget.BudgetLimit.Amount='19.33';assert.throws(evaluate,/budget limit changed/);
 snapshot.Budget.BudgetLimit.Amount='20.29';assert.equal(evaluate().devBufferedMicroUsd,20282160);
 assert.equal(evaluate().accountBufferedMicroUsd,19314160);
 assert.equal(evaluate().taskTotalMicroUsd,9439160);
 assert.throws(()=>evaluate({...review,taskCeilingMicroUsd:9439159}),/task spending margin insufficient/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.85084';assert.equal(evaluate().devBufferedMicroUsd,20290000);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.850841';assert.throws(evaluate,/AWS spending margin insufficient/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.843';
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='6.560841';assert.throws(evaluate,/AWS spending margin insufficient/);
});

test('campaign-specific 21.24 dev and 20.28 account amendment verifies both margins',()=>{
 const campaignId='v2-adaptive-e2e-20261204040000';
 const review:ScientificCycleCostReviewV2={schemaVersion:'14B.scientific-cycle-cost-review.7',
  campaignId,month:new Date(now*1000).toISOString().slice(0,7),taskCeilingMicroUsd:10400000,
  priorCommittedMicroUsd:8439160,priorUnreportedMicroUsd:8439160,operationalAllowanceMicroUsd:1000000,
  accountBaselineMicroUsd:5855000,devBaselineMicroUsd:10843000,accountBackgroundMicroUsd:4000000};
 const snapshot=dev(),reported=account();
 snapshot.Budget.CalculatedSpend.ForecastedSpend={Unit:'USD',Amount:'10.843'};
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.875';
 snapshot.Budget.BudgetLimit.Amount='21.24';
 const evaluate=(cost=review)=>inspectScientificCycleCostV2(cost,reported,snapshot,campaignId,now,956240);
 assert.throws(evaluate,/budget limit changed/);
 reported.Budget.BudgetLimit.Amount='20.28';
 assert.equal(evaluate().accountBufferedMicroUsd,20270400);
 assert.equal(evaluate().devBufferedMicroUsd,21238400);
 assert.equal(evaluate().taskTotalMicroUsd,10395400);
 assert.throws(()=>evaluate({...review,taskCeilingMicroUsd:10400001}),/task ceiling/);
 const foreign='v2-adaptive-e2e-20261204050000';
 assert.throws(()=>inspectScientificCycleCostV2({...review,campaignId:foreign},reported,snapshot,foreign,now,956240),/campaign/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.844601';
 assert.throws(evaluate,/AWS spending margin insufficient/);
 snapshot.Budget.CalculatedSpend.ForecastedSpend.Amount='10.8446';
 assert.equal(evaluate().devBufferedMicroUsd,21240000);
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.884601';
 assert.throws(evaluate,/AWS spending margin insufficient/);
 reported.Budget.CalculatedSpend.ForecastedSpend.Amount='5.8846';
 assert.equal(evaluate().accountBufferedMicroUsd,20280000);
 const live=reported.Budget as typeof reported.Budget & {Metrics?:string[];BillingViewArn?:string;CostTypes?:unknown};
 live.Metrics=['UnblendedCost'];live.BillingViewArn='arn:aws:billing::000000000000:billingview/primary';
 Reflect.deleteProperty(live,'CostTypes');
 live.BudgetLimit.Amount='50.00';
 assert.equal(evaluate().account.limitMicroUsd,20280000);
 assert.equal(evaluate().account.configuredBudgetLimitMicroUsd,50000000);
 live.BillingViewArn='arn:aws:billing::000000000000:billingview/filtered';
 assert.throws(evaluate,/primary account accounting scope/);
 live.BillingViewArn='arn:aws:billing::000000000000:billingview/primary';
 live.CalculatedSpend.ForecastedSpend.Amount='5.884601';
 assert.throws(evaluate,/AWS spending margin insufficient/);

});
