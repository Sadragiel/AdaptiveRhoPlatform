/** Validate one read-only AWS Budgets response. No forecast substitution,
 * credit/free-tier assumptions, reservation or launch authorization. */
export function inspectScientificBudgetEvidenceV2(response:any,scope:'account'|'dev',now:number,maximumAgeSeconds:21600|43200|86400|null=21600,
 devLimitMicroUsd:15000000|15120000|17420000|18370000|19330000|20290000|21240000=15000000,accountLimitMicroUsd:20000000|20280000=20000000,allowPrimaryAccountBudget=false){
 if(maximumAgeSeconds!==null&&![21600,43200,86400].includes(maximumAgeSeconds))throw Error('unreviewed budget freshness policy');
 if(!['account','dev'].includes(scope)||!Number.isSafeInteger(now)||now<0)throw Error('invalid budget evidence context');
 const b=response?.Budget,name=scope==='account'?'AdaptiveRhoPlatform-Monthly-20USD':'adaptive-rho-dev-monthly-5usd';
 const money=(v:any)=>{
  if(v?.Unit!=='USD'||typeof v.Amount!=='string'||!/^\d+(?:\.\d{1,6})?$/.test(v.Amount))throw Error('unknown USD amount');
  const [whole,fraction='']=v.Amount.split('.');const value=Number(BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0')));
  if(!Number.isSafeInteger(value))throw Error('USD amount overflow');return value;
 };
 if(b?.BudgetName!==name||b.BudgetType!=='COST'||b.TimeUnit!=='MONTHLY')throw Error('wrong budget identity/type');
 if(![15000000,15120000,17420000,18370000,19330000,20290000,21240000].includes(devLimitMicroUsd))throw Error('unreviewed dev budget limit');
 if(![20000000,20280000].includes(accountLimitMicroUsd))throw Error('unreviewed account budget limit');
 const reportedBudgetLimit=money(b.BudgetLimit),limit=scope==='account'?accountLimitMicroUsd:devLimitMicroUsd;
 const primaryAccountBudget=scope==='account'&&allowPrimaryAccountBudget&&accountLimitMicroUsd===20280000&&reportedBudgetLimit===50000000;
 if(reportedBudgetLimit!==limit&&!primaryAccountBudget)throw Error('budget limit changed');
 if(primaryAccountBudget&&(b.CostTypes!==undefined||JSON.stringify(b.Metrics)!=='["UnblendedCost"]'||
  !/^arn:aws:billing::[0-9]{12}:billingview\/primary$/.test(b.BillingViewArn??'')))
  throw Error('unreviewed primary account accounting scope');
 const filters=b.CostFilters??{};
 if(scope==='account'?Object.keys(filters).length!==0:
  JSON.stringify(filters)!==JSON.stringify({TagKeyValue:['user:BudgetScope$AdaptiveRhoPlatform-dev']}))throw Error('budget scope changed');
 if(b.FilterExpression!==undefined)throw Error('unreviewed budget filter expression');
 const updated=Date.parse(b.LastUpdatedTime)/1000;
 if(!Number.isFinite(updated)||updated>now||(maximumAgeSeconds!==null&&now-updated>maximumAgeSeconds))throw Error('stale or future budget evidence');
 const start=Date.parse(b.TimePeriod?.Start)/1000,end=Date.parse(b.TimePeriod?.End)/1000;
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>now||end<=now)throw Error('budget period inactive');
 const actual=money(b.CalculatedSpend?.ActualSpend);
 const forecast=b.CalculatedSpend?.ForecastedSpend===undefined?null:money(b.CalculatedSpend.ForecastedSpend);
 return Object.freeze({scope,limitMicroUsd:limit,actualMicroUsd:actual,forecastMicroUsd:forecast,
  updatedAt:updated,maximumAgeSeconds,...(primaryAccountBudget?{configuredBudgetLimitMicroUsd:reportedBudgetLimit}:{}),remainingReportedMicroUsd:Math.max(0,limit-actual),
  includesCredits:b.CostTypes?.IncludeCredit===true,includesRefunds:b.CostTypes?.IncludeRefund===true,
  scopeIsTagFiltered:scope==='dev',launchAuthorized:false,realTimeSpendingCap:false});
}

export interface ScientificCycleCostReviewV2 {
 schemaVersion:'14B.scientific-cycle-cost-review.1'|'14B.scientific-cycle-cost-review.2'|'14B.scientific-cycle-cost-review.3'|'14B.scientific-cycle-cost-review.4'|'14B.scientific-cycle-cost-review.5'|'14B.scientific-cycle-cost-review.6'|'14B.scientific-cycle-cost-review.7';
 campaignId:string;
 month:string;
 taskCeilingMicroUsd:number;
 priorCommittedMicroUsd:number;
 priorUnreportedMicroUsd:number;
 operationalAllowanceMicroUsd:number;
 accountBaselineMicroUsd:number;
 devBaselineMicroUsd:number;
 accountBackgroundMicroUsd:number;
}

export function scientificCycleDevLimitMicroUsd(review?:Pick<ScientificCycleCostReviewV2,'schemaVersion'>){
 if(!review||review.schemaVersion==='14B.scientific-cycle-cost-review.1')return 15000000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.2')return 15120000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.3')return 17420000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.4')return 18370000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.5')return 19330000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.6')return 20290000;
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.7')return 21240000;
 throw Error('unreviewed scientific cycle budget policy');
}

export function scientificCycleAccountLimitMicroUsd(review?:Pick<ScientificCycleCostReviewV2,'schemaVersion'>){
 return review?.schemaVersion==='14B.scientific-cycle-cost-review.7'?20280000:20000000;
}

export function scientificCycleAccountBudgetMatches(review:Pick<ScientificCycleCostReviewV2,'schemaVersion'>|undefined,limitUsd:number){
 return limitUsd===scientificCycleAccountLimitMicroUsd(review)/1_000_000||
  (review?.schemaVersion==='14B.scientific-cycle-cost-review.7'&&limitUsd===50);
}

/** Explicitly reviewed billing-lag path for one technical campaign. Validate
 * reported budgets without rewriting their timestamps. Committed costs count
 * once toward the task ceiling. For AWS margins, add only the unreflected
 * portion to the observed/forecast baseline. The internal ledger is separate. */
export function inspectScientificCycleCostV2(review:ScientificCycleCostReviewV2,accountRaw:unknown,devRaw:unknown,
 campaignId:string,now:number,combinedReservationMicroUsd:number){
 const amounts=['taskCeilingMicroUsd','priorCommittedMicroUsd','priorUnreportedMicroUsd','operationalAllowanceMicroUsd',
  'accountBaselineMicroUsd','devBaselineMicroUsd','accountBackgroundMicroUsd'] as const;
 if(!review||Object.keys(review).sort().join('|')!==['schemaVersion','campaignId','month',...amounts].sort().join('|')||
  review.campaignId!==campaignId||
  !/^v2-adaptive-e2e-[0-9]{14}$/.test(campaignId)||review.month!==new Date(now*1000).toISOString().slice(0,7)||
  amounts.some(key=>!Number.isSafeInteger(review[key])||review[key]<0||review[key]>20_000_000)||
  !Number.isSafeInteger(combinedReservationMicroUsd)||combinedReservationMicroUsd<1||combinedReservationMicroUsd>999440||
  review.priorUnreportedMicroUsd>review.priorCommittedMicroUsd)
  throw Error('invalid reviewed scientific cycle costs');
 const devLimit=scientificCycleDevLimitMicroUsd(review);
 if(review.schemaVersion==='14B.scientific-cycle-cost-review.7'&&
  (campaignId!=='v2-adaptive-e2e-20261204040000'||review.taskCeilingMicroUsd!==10400000))
  throw Error('cycle budget amendment does not cover this campaign or task ceiling');
 const account=inspectScientificBudgetEvidenceV2(accountRaw,'account',now,null,devLimit,scientificCycleAccountLimitMicroUsd(review),review.schemaVersion==='14B.scientific-cycle-cost-review.7'),dev=inspectScientificBudgetEvidenceV2(devRaw,'dev',now,null,devLimit);
 if(devLimit!==15000000&&(dev.forecastMicroUsd===null||dev.forecastMicroUsd===0))
  throw Error('dev forecast unavailable after budget amendment');
 const taskTotalMicroUsd=review.priorCommittedMicroUsd+review.operationalAllowanceMicroUsd+combinedReservationMicroUsd;
 if(taskTotalMicroUsd>review.taskCeilingMicroUsd)throw Error('reviewed task spending margin insufficient');
 const unsettled=review.priorUnreportedMicroUsd+review.operationalAllowanceMicroUsd+combinedReservationMicroUsd;
 const accountBufferedMicroUsd=Math.max(review.accountBaselineMicroUsd,account.actualMicroUsd,account.forecastMicroUsd??0)+
  unsettled+review.accountBackgroundMicroUsd;
 const devBufferedMicroUsd=Math.max(review.devBaselineMicroUsd,dev.actualMicroUsd,dev.forecastMicroUsd??0)+unsettled;
 if(accountBufferedMicroUsd>account.limitMicroUsd||devBufferedMicroUsd>dev.limitMicroUsd)
  throw Error('reviewed AWS spending margin insufficient');
 return Object.freeze({account,dev,accountBufferedMicroUsd,devBufferedMicroUsd,taskTotalMicroUsd});
}
