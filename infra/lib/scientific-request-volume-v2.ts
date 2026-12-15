import {scientificStagesV2,scientificWorkKeyV2,type ScientificStageV2} from './scientific-work-contract-v2.js';

/** Offline bound for the existing publisher, NOT a new runtime restriction.
 * A valid entry cannot be shorter than this ASCII representation. Ignoring the
 * envelope and commas makes the quotient conservative. Manifest size applies
 * before the first put; actual version IDs can only make it larger. */
export function scientificPublicationVolumeV2(campaign:string,configurationHash:string,stage:ScientificStageV2){
 const prefix=scientificWorkKeyV2(campaign,configurationHash,stage);
 const minimumEntryBytes=Buffer.byteLength(JSON.stringify({path:'x',key:prefix+'/objects/'+'0'.repeat(64),version_id:'x',sha256:'sha256:'+'0'.repeat(64),bytes:0}));
 const maximumFileEntries=Math.min(4096,Math.floor(262144/minimumEntryBytes));
 const maximumObjects=maximumFileEntries+1;
 return Object.freeze({minimumEntryBytes,maximumFileEntries,maximumObjects,
  maximumPutRequests:maximumObjects,maximumVerificationGets:maximumObjects,
  maximumGuardCalls:2*maximumObjects+1,maximumStoredBytes:100000000+262144,
  scope:'one-publisher-invocation',wholeCampaignAuditComplete:false});
}

function integer(n:number,min=0){if(!Number.isSafeInteger(n)||n<min)throw Error('invalid request-volume integer');}
/** One materializer invocation, including its second, cached integrity pass.
 * Completion/campaign reads are NOT cached. Settings are read separately by
 * bootstrap. Returned counts exclude dispatch, claims and later publication. */
export function scientificMaterializationVolumeV2(campaign:string,configurationHash:string,stage:ScientificStageV2){
 scientificWorkKeyV2(campaign,configurationHash,stage);
 const ancestors=scientificStagesV2.slice(0,scientificStagesV2.indexOf(stage));
 const maximumAncestorObjectGets=ancestors.reduce((n,s)=>n+scientificPublicationVolumeV2(campaign,configurationHash,s).maximumObjects,0);
 return Object.freeze({maximumAncestorObjectGets,maximumSettingsGets:1,
  maximumS3Gets:maximumAncestorObjectGets+1,
  maximumCampaignGets:4,maximumCompletionGets:4*ancestors.length,
  // Files share one 100MB input cap, not one cap per ancestor.
  maximumDownloadedBytes:(ancestors.length?100000000:0)+(ancestors.length+1)*262144,
  scope:'one-materializer-plus-settings',wholeCampaignAuditComplete:false});
}
/** One monitor lifetime. An initial campaign read precedes the check loop.
 * Each check does campaign/binding/claim/campaign reads. Include initial and
 * final checks plus a conservative ceil(seconds) polling allowance, including
 * an in-flight check at cancellation. No SDK retry/caching discount. */
export function scientificMonitorVolumeV2(deadlineSeconds:number,processStarts:number){
 integer(deadlineSeconds,1);integer(processStarts);
 if(deadlineSeconds>600)throw Error('monitor exceeds runtime deadline limit');
 const checks=(deadlineSeconds+2)*processStarts;
 const maximumCampaignGets=processStarts+2*checks,maximumBindingGets=checks,maximumClaimGets=checks;
 const maximumStrongGets=maximumCampaignGets+maximumBindingGets+maximumClaimGets;
 for(const n of [checks,maximumCampaignGets,maximumStrongGets])integer(n);
 return Object.freeze({maximumChecks:checks,maximumCampaignGets,maximumBindingGets,maximumClaimGets,
  maximumStrongGets,scope:'worker-monitor-only',wholeCampaignAuditComplete:false});
}
/** Component envelope for all eight starts, including failed work. Independently
 * maximize each category across all stages, rather than assuming five successful
 * Python workers plus exactly two DP workers. Execution's one report PUT/GET is
 * smaller than this generic publisher bound. Collector/Lambda I/O is separate. */
export function scientificWorkerIoComponentsV2(campaign:string,configurationHash:string,deadlineSeconds:number){
 const starts=8;
 const publications=scientificStagesV2.map(s=>scientificPublicationVolumeV2(campaign,configurationHash,s));
 const inputs=scientificStagesV2.map(s=>scientificMaterializationVolumeV2(campaign,configurationHash,s));
 const monitor=scientificMonitorVolumeV2(deadlineSeconds,starts);
 const publicationObjects=starts*Math.max(...publications.map(p=>p.maximumObjects));
 const publicationGuardGets=starts*3*Math.max(...publications.map(p=>p.maximumGuardCalls));
 const materializationGets=starts*Math.max(...inputs.map(p=>p.maximumCampaignGets+p.maximumCompletionGets));
 const attachmentGets=starts*30;
 return Object.freeze({scope:'worker-io-components-not-whole-campaign',wholeCampaignAuditComplete:false,
  maximumS3PutAttempts:publicationObjects,
  maximumS3GetAttempts:publicationObjects+starts*Math.max(...inputs.map(p=>p.maximumS3Gets)),
  maximumPublicationGuardGets:publicationGuardGets,maximumMaterializationGets:materializationGets,
  maximumAttachmentGets:attachmentGets,maximumMonitorGets:monitor.maximumStrongGets,
  maximumComponentStrongGets:publicationGuardGets+materializationGets+attachmentGets+monitor.maximumStrongGets,
  // Output bytes and input bytes are not all network-egress billable bytes.
  maximumPublishedBytes:starts*Math.max(...publications.map(p=>p.maximumStoredBytes)),
  maximumMaterializationBytes:starts*Math.max(...inputs.map(p=>p.maximumDownloadedBytes)),
  exclusions:['host-dispatch-and-claim','control-table-writes','dp-store','collector-and-lambdas','logs','storage-duration','network-billing'] as const});
}
/** Host/bootstrap and one-shot claims, separate from materializer, monitor and
 * publisher. Source expansion per process: workerBody4 + inspectLaunch4 + two
 * inspectDispatch2 + initial inspect1 + claimWorker2 = 15 strong Get attempts.
 * Execution handoff adds outer inspect1 + recordExecutionReport3.
 * Claim transaction: one Put/four ConditionChecks; report: one Put/two checks.
 * Includes failed starts, not SDK retries, and is NOT a billable-unit estimate. */
export function scientificWorkerHostVolumeV2(processStarts:number,executionStarts:number){
 integer(processStarts);integer(executionStarts);
 if(executionStarts>processStarts)throw Error('execution starts exceed total starts');
 const maximumStrongGetAttempts=15*processStarts+4*executionStarts;
 const maximumTransactionAttempts=processStarts+executionStarts;
 const maximumPutItems=maximumTransactionAttempts;
 const maximumConditionCheckItems=4*processStarts+2*executionStarts;
 for(const n of [maximumStrongGetAttempts,maximumTransactionAttempts,maximumConditionCheckItems])integer(n);
 return Object.freeze({maximumStrongGetAttempts,maximumTransactionAttempts,maximumPutItems,
  maximumConditionCheckItems,scope:'worker-host-bootstrap-claim-and-report-only',
  wholeCampaignAuditComplete:false});
}
/** DP-store API attempts only. Each segment emits at most its first DP, each
 * lease attempt submits at most once. Include all process starts (also failed
 * ones). No SDK retries assumed: the .NET worker sets MaxErrorRetry=0.
 * Independent worst cases intentionally overcount mutually exclusive paths.
 * Conditional failures still count as attempts, not free operations. Full item
 * sizes and failed-condition billing are needed before deriving a dollar cost. */
export function distinguishedPointRequestVolumeV2(walkCount:number,partitionCount:number,maxLeaseAttempts:number,processStarts:number){
 integer(walkCount,2);integer(partitionCount,1);integer(maxLeaseAttempts,1);integer(processStarts);
 if(partitionCount>walkCount)throw Error('more partitions than walks');
 const records=Math.ceil(walkCount/partitionCount)*maxLeaseAttempts*processStarts;
 integer(records);
 const maximumPutAttempts=records*3,maximumStrongGetAttempts=records*2;
 integer(maximumPutAttempts);integer(maximumStrongGetAttempts);
 return Object.freeze({maximumSubmittedRecords:records,maximumPointPutAttempts:records,
  maximumSolutionPutAttempts:records,maximumProofPutAttempts:records,
  maximumCollisionGets:records,maximumBatchSolutionGets:records,
  maximumPutAttempts,maximumStrongGetAttempts,
  scope:'dp-store-only',wholeCampaignAuditComplete:false});
}
/** Count BILLABLE units, not API calls. Pass full item bytes including attribute
 * names; for updates use max(before,after). For transactions call per item, not
 * once for the envelope. Zero-byte/missing reads still consume minimum capacity.
 * No free tier, caching, transaction-failure discount, or index assumption. */
export function dynamoReadHalfUnitsV2(itemBytes:number,calls:number,consistency:'eventual'|'strong'|'transactional'){
 integer(itemBytes);integer(calls);
 const multiplier={eventual:1,strong:2,transactional:4}[consistency];
 if(!multiplier)throw Error('invalid consistency');
 const value=Math.max(1,Math.ceil(itemBytes/4096))*multiplier*calls;
 integer(value);return value;
}
export function dynamoWriteUnitsV2(itemBytes:number,calls:number,transactional:boolean){
 integer(itemBytes);integer(calls);if(typeof transactional!=='boolean')throw Error('invalid transactional flag');
 const value=Math.max(1,Math.ceil(itemBytes/1024))*(transactional?2:1)*calls;
 integer(value);return value;
}
/** Rational prices in nanoUSD avoid rounding each fractional-microUSD request
 * upward. Round only once at the line total, conservatively to whole microUSD. */
export function costMicroUsdV2(units:number,nanoUsdNumerator:number,unitDenominator=1){
 integer(units);integer(nanoUsdNumerator);integer(unitDenominator,1);
 const denominator=BigInt(unitDenominator)*1000n;
 const result=Number((BigInt(units)*BigInt(nanoUsdNumerator)+denominator-1n)/denominator);
 integer(result);return result;
}
