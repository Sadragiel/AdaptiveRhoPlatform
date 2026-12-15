import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectPilotFinancialHeadroomV2,pilotBudgetNamesV2} from '../lib/scientific-pilot-financial-gate-v2.js';

const accountId='000000000000',now=Date.parse('2026-12-04T08:00:00Z')/1000;
const money=(Amount:string)=>({Amount,Unit:'USD'});
function fixtures(){
 const budget=(name:string,TimeUnit:string,limit:string,actual:string,forecast?:string)=>({BudgetName:name,BudgetType:'COST',
  TimeUnit,BudgetLimit:money(limit),LastUpdatedTime:'2026-12-04T07:00:00Z',
  TimePeriod:{Start:'2026-01-01',End:'2027-01-01'},CalculatedSpend:{ActualSpend:money(actual),...(forecast?{ForecastedSpend:money(forecast)}:{})}});
 const view={BillingViewArn:'arn:aws:billing::'+accountId+':billingview/primary',Metrics:['UnblendedCost']};
 return {accountId,now,exposure:{month:'2026-12',day:'2026-12-04',taskCommittedMicroUsd:0,
  accountUnreportedMicroUsd:15_000_000,devExposureFloorMicroUsd:21_238_400,dailyUnreportedMicroUsd:0},
  reservationMicroUsd:981_954,budgets:{
   dev:{Budget:{...budget(pilotBudgetNamesV2.dev,'MONTHLY','24.19','0.742','10.216'),CostFilters:{TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']}}},
   account:{Budget:{...budget(pilotBudgetNamesV2.account,'MONTHLY','50','0.857','4.844'),...view}},
   daily:{Budget:{...budget(pilotBudgetNamesV2.daily,'DAILY','5','0.211'),...view,
    FilterExpression:{Not:{Dimensions:{Key:'RECORD_TYPE',Values:['Credit','Refund']}}}}},
  }};
}

test('pilot fits the exact amended dev ceiling and preserves exposure',()=>{
 const f=fixtures();
 const accepted=inspectPilotFinancialHeadroomV2(f);
 assert.equal(accepted.projected.dev,22_220_354);
 assert.equal(accepted.limits.dev-accepted.projected.dev,1_969_646);
 for(const amount of ['23.23','24.20']){
  f.budgets.dev.Budget.BudgetLimit=money(amount);
  assert.throws(()=>inspectPilotFinancialHeadroomV2(f),/dev budget changed from approved amount/);
 }
 f.budgets.dev.Budget.BudgetLimit=money('24.19');
 f.budgets.dev.Budget.CalculatedSpend.ForecastedSpend=money('23.208047');
 assert.throws(()=>inspectPilotFinancialHeadroomV2(f),/dev projected 24190001 microUSD exceeds approved 24190000/);
});

test('reconciled budgets cover each independent dimension and strong scope',()=>{
 const f=fixtures();f.reservationMicroUsd=1600;
 const accepted=inspectPilotFinancialHeadroomV2(f);
 assert.deepEqual(accepted.projected,{task:1600,account:19845600,dev:21240000,daily:212600});
 assert.equal(accepted.launchAuthorized,false);
 const check=(change:(f:ReturnType<typeof fixtures>)=>void,reason:RegExp)=>{
  const amended=structuredClone(f);change(amended);
  assert.throws(()=>inspectPilotFinancialHeadroomV2(amended),reason);
 };
 check(i=>{i.exposure.day='2026-12-03';},/daily exposure/);
 check(i=>{i.exposure.devExposureFloorMicroUsd=0;},/baseline was waived/);
 check(i=>{i.exposure.taskCommittedMicroUsd=10_399_999;},/task projected/);
 check(i=>{i.exposure.dailyUnreportedMicroUsd=4_900_000;},/daily projected 5112600 microUSD exceeds approved 5000000/);
 check(i=>{i.budgets.daily.Budget.BudgetLimit=money('3');},/daily budget changed from approved amount/);
 check(i=>{i.exposure.accountUnreportedMicroUsd=48_000_000;},/account projected/);
 check(i=>{i.budgets.account.Budget.BillingViewArn=i.budgets.account.Budget.BillingViewArn.replace(accountId,'111111111111');},/billingview/);
 check(i=>{i.budgets.daily.Budget.FilterExpression.Not.Dimensions.Values=['Credit'];},/Refund/);
 check(i=>{i.budgets.dev.Budget.LastUpdatedTime='2026-12-02T00:00:00Z';},/freshness interval/);
});
