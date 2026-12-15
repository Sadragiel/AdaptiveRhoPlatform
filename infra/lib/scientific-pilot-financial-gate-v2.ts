import assert from 'node:assert/strict';

export const pilotBudgetNamesV2 = {
 account:'AdaptiveRhoPlatform-Monthly-20USD',dev:'adaptive-rho-dev-monthly-5usd',daily:'My Budget',
} as const;

export interface PilotExposureV2 {
 month:string;
 day:string;
 taskCommittedMicroUsd:number;
 accountUnreportedMicroUsd:number;
 devExposureFloorMicroUsd:number;
 dailyUnreportedMicroUsd:number;
}

const approvedLimits={task:10_400_000,account:50_000_000,dev:24_190_000,daily:5_000_000};
const initialDevExposure=21_238_400;
const keys=['month','day','taskCommittedMicroUsd','accountUnreportedMicroUsd','devExposureFloorMicroUsd','dailyUnreportedMicroUsd'];

function usd(value:any){
 assert(value?.Unit==='USD'&&typeof value.Amount==='string'&&/^\d+(?:\.\d{1,6})?$/.test(value.Amount),'pilot budget requires exact USD amounts');
 const [whole,fraction='']=value.Amount.split('.');
 const result=Number(BigInt(whole)*1_000_000n+BigInt(fraction.padEnd(6,'0')));
 assert(Number.isSafeInteger(result),'pilot budget amount out of range');
 return result;
}

export function inspectPilotFinancialHeadroomV2(input:{
 accountId:string;now:number;exposure:PilotExposureV2;reservationMicroUsd:number;
 budgets:Record<keyof typeof pilotBudgetNamesV2,unknown>;
}){
 const {accountId,now,exposure,reservationMicroUsd,budgets}=input;
 assert.match(accountId,/^\d{12}$/);
 assert(Number.isSafeInteger(now)&&now>0);
 const today=new Date(now*1000).toISOString().slice(0,10);
 assert.deepEqual(Object.keys(exposure).sort(),[...keys].sort());
 assert.equal(exposure.month,today.slice(0,7),'pilot monthly exposure needs reconciliation');
 assert.equal(exposure.day,today,'pilot daily exposure needs reconciliation');
 for(const key of ['taskCommittedMicroUsd','accountUnreportedMicroUsd','devExposureFloorMicroUsd','dailyUnreportedMicroUsd'] as const){
  assert(Number.isSafeInteger(exposure[key])&&exposure[key]>=0&&exposure[key]<=approvedLimits.account,'invalid unreconciled exposure');
 }
 assert(exposure.devExposureFloorMicroUsd>=initialDevExposure,'approved conservative dev baseline was waived');
 assert(Number.isSafeInteger(reservationMicroUsd)&&reservationMicroUsd>0&&reservationMicroUsd<=1_000_000);

 const observations=Object.fromEntries((Object.keys(pilotBudgetNamesV2) as (keyof typeof pilotBudgetNamesV2)[]).map(scope=>{
  const b=(budgets[scope] as {Budget?:any})?.Budget;
  assert(b,'missing pilot budget evidence');
  assert.equal(b.BudgetName,pilotBudgetNamesV2[scope]);
  assert.equal(b.BudgetType,'COST');
  assert.equal(b.TimeUnit,scope==='daily'?'DAILY':'MONTHLY');
  assert.equal(usd(b.BudgetLimit),approvedLimits[scope],scope+' budget changed from approved amount');
  if(scope==='dev'){
   assert.deepEqual(b.CostFilters,{TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']});
   assert(b.FilterExpression===undefined&&b.BillingViewArn===undefined);
  }else{
   assert.deepEqual(b.CostFilters??{},{});
   assert.equal(b.BillingViewArn,'arn:aws:billing::'+accountId+':billingview/primary');
   assert.deepEqual(b.Metrics,['UnblendedCost']);
   assert.deepEqual(b.FilterExpression,scope==='daily'?{Not:{Dimensions:{Key:'RECORD_TYPE',Values:['Credit','Refund']}}}:undefined);
   assert.equal(b.CostTypes,undefined);
  }
  const updated=Date.parse(b.LastUpdatedTime)/1000,start=Date.parse(b.TimePeriod?.Start)/1000,end=Date.parse(b.TimePeriod?.End)/1000;
  assert(Number.isFinite(updated)&&updated<=now&&now-updated<=86400,scope+' budget evidence outside reviewed freshness interval');
  assert(Number.isFinite(start)&&start<=now&&Number.isFinite(end)&&now<end,'inactive pilot budget');
  const actual=usd(b.CalculatedSpend?.ActualSpend);
  const forecast=b.CalculatedSpend?.ForecastedSpend===undefined?undefined:usd(b.CalculatedSpend.ForecastedSpend);
  if(scope!=='daily')assert(forecast!==undefined,'monthly forecast unavailable');
  return [scope,{actualMicroUsd:actual,forecastMicroUsd:forecast,updatedAt:updated}];
 })) as Record<keyof typeof pilotBudgetNamesV2,{actualMicroUsd:number;forecastMicroUsd?:number;updatedAt:number}>;

 const reported=(scope:keyof typeof pilotBudgetNamesV2)=>Math.max(observations[scope].actualMicroUsd,observations[scope].forecastMicroUsd??0);
 const projected={
  task:exposure.taskCommittedMicroUsd+reservationMicroUsd,
  account:reported('account')+exposure.accountUnreportedMicroUsd+reservationMicroUsd,
  dev:Math.max(exposure.devExposureFloorMicroUsd,reported('dev'))+reservationMicroUsd,
  daily:reported('daily')+exposure.dailyUnreportedMicroUsd+reservationMicroUsd,
 };
 for(const scope of ['task','account','dev','daily'] as const)
  assert(projected[scope]<=approvedLimits[scope],`pilot ${scope} projected ${projected[scope]} microUSD exceeds approved ${approvedLimits[scope]} microUSD`);
 return {observations,projected,limits:{...approvedLimits},readOnly:true,launchAuthorized:false};
}
