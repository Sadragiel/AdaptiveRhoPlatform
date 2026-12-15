import {contentHash} from './cloud-worker-contract.js';
import {validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';
import {parseScientificBundle} from './scientific-worker.js';

const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('invalid controller scope fields');};
const hash=(v:unknown)=>typeof v==='string'&&v.length===71&&/^sha256:[a-f0-9]{64}$/.test(v);
const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v)&&!/[\r\n]/.test(v);
const integer=(n:unknown,min:number,max:number)=>Number.isSafeInteger(n)&&(n as number)>=min&&(n as number)<=max;
export interface AdaptiveControllerScope {
 schemaVersion:'14B.adaptive-controller-scope.1';campaign:string;grantHash:string;initialSessionHash:string;
 runtime:AdaptiveTaskRuntime;runtimeInventoryHash:string;sourceBundleHash:string;sourceExperimentId:string;configurationHash:string;
 functionArn:string;functionVersion:string;executionArn:string;maximumSamples:number;progressIntervalMilliseconds:number;
 deadline:number;maximumTicks:number;maximumStarts:number;maximumWorkers:number;
 cost:{evidenceHash:string;fixedMicroUsd:number;perTickMicroUsd:number;perStartMicroUsd:number;maximumMicroUsd:number};
}
/** Optional versioned policy in the hash-pinned C# bounds. Absence preserves
 * historical behavior/bytes. A supplied policy must match ALL cost evidence;
 * it does not subtract anything from the host's full estimate or grant. */
export function validateReservedOverheadPolicy(policy:unknown,cost:AdaptiveControllerScope['cost']):void {
 if(policy===undefined||policy===null)return;
 const p=policy as any;
 exact(p,['SchemaVersion','FixedReservedMicroUsd','MaximumMicroUsd','EvidenceHash']);
 if(p.SchemaVersion!=='14B.reserved-overhead-policy.1'||!hash(p.EvidenceHash)||
  !integer(p.MaximumMicroUsd,1,1000000)||!integer(p.FixedReservedMicroUsd,0,p.MaximumMicroUsd-1)||
  p.EvidenceHash!==cost.evidenceHash||p.FixedReservedMicroUsd!==cost.fixedMicroUsd||p.MaximumMicroUsd!==cost.maximumMicroUsd)
  throw Error('reserved-overhead policy differs from frozen cost evidence');
}
export function parseAdaptiveControllerScope(bytes:Uint8Array,pin:string):AdaptiveControllerScope {
 if(!hash(pin)||bytes.byteLength>32768||contentHash(bytes)!==pin)throw Error('controller scope pin mismatch');
 const s=JSON.parse(Buffer.from(bytes).toString('utf8'));
 exact(s,['schemaVersion','campaign','grantHash','initialSessionHash','runtime','runtimeInventoryHash','sourceBundleHash','sourceExperimentId','configurationHash',
  'functionArn','functionVersion','executionArn','maximumSamples','progressIntervalMilliseconds','deadline','maximumTicks','maximumStarts','maximumWorkers','cost']);
 exact(s.cost,['evidenceHash','fixedMicroUsd','perTickMicroUsd','perStartMicroUsd','maximumMicroUsd']);
 const r=validateAdaptiveRuntime(s.runtime),account=r.cluster.split(':')[4];
 if(s.schemaVersion!=='14B.adaptive-controller-scope.1'||!id(s.campaign)||!id(s.sourceExperimentId)||
  [s.grantHash,s.initialSessionHash,s.runtimeInventoryHash,s.sourceBundleHash,s.configurationHash,s.cost.evidenceHash].some(v=>!hash(v))||
  typeof s.functionVersion!=='string'||!/^[1-9][0-9]{0,8}$/.test(s.functionVersion)||/[\r\n]/.test(s.functionVersion)||
  s.functionArn!==`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-controller:${s.functionVersion}`||
  typeof s.executionArn!=='string'||!new RegExp(`^arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-adaptive-controller:[A-Za-z0-9_-]{1,80}$`).test(s.executionArn)||/[\r\n]/.test(s.executionArn)||
  !integer(s.maximumSamples,2,128)||!integer(s.progressIntervalMilliseconds,100,60000)||!integer(s.deadline,1,Number.MAX_SAFE_INTEGER)||
  !integer(s.maximumTicks,1,128)||!integer(s.maximumStarts,1,16)||!integer(s.maximumWorkers,1,2)||s.maximumWorkers>s.maximumStarts||
  !integer(s.cost.fixedMicroUsd,0,1000000)||!integer(s.cost.perTickMicroUsd,1,1000000)||!integer(s.cost.perStartMicroUsd,1,1000000)||!integer(s.cost.maximumMicroUsd,1,1000000)||
  s.cost.fixedMicroUsd+s.maximumTicks*s.cost.perTickMicroUsd+s.maximumStarts*s.cost.perStartMicroUsd>s.cost.maximumMicroUsd)
  throw Error('unbounded controller scope');
 return s;
}
/** Scope is operator-approved evidence, NOT a price discovery API or invoice cap.
 * Charge the whole planned lifetime of each start, never refund after STOPPED. */
export function adaptiveControllerCost(s:AdaptiveControllerScope,canonical:string,initialDigest:string,sequence:number,enforceMonotonic=true){
 const state=JSON.parse(canonical),c=state.Campaign,p=c?.Boundary?.Plan;
 validateReservedOverheadPolicy(state.Bounds?.ReservedOverheadPolicy,s.cost);
 if(initialDigest!==s.initialSessionHash||state.SchemaVersion!=='14B.adaptive-session.2'||p?.CampaignId!==s.campaign||
  p.MaximumTotalStarts!==s.maximumStarts||p.MaximumConcurrentWorkers!==s.maximumWorkers||p.DeadlineUnixSeconds!==s.deadline||
  c.MaximumReservedMicroUsd!==s.cost.maximumMicroUsd||c.PerStartReserveMicroUsd!==s.cost.perStartMicroUsd||
  !Array.isArray(c.Starts)||c.Starts.length>s.maximumStarts||c.Starts.some((t:any)=>t.ReservedMicroUsd!==s.cost.perStartMicroUsd)||
  !integer(sequence,0,s.maximumTicks-1))throw Error('controller cost scope differs from session');
 const estimate=s.cost.fixedMicroUsd+(sequence+1)*s.cost.perTickMicroUsd+c.Starts.length*s.cost.perStartMicroUsd;
 if(estimate>s.cost.maximumMicroUsd||typeof state.LastEstimatedCostUsd!=='number'||!Number.isFinite(state.LastEstimatedCostUsd)||
  (enforceMonotonic&&estimate/1000000<state.LastEstimatedCostUsd))throw Error('controller cost regressed or exceeded envelope');
 return estimate;
}
/** Only epoch identity and distinguished bits can change in the scientific
 * bundle. The ACTUAL C# plan supplies batching/concurrency/restarts separately.
 * Different candidate/configuration selection needs a separately bound source. */
export function adaptiveEpochBundle(s:AdaptiveControllerScope,source:Uint8Array,plan:any){
 if(contentHash(source)!==s.sourceBundleHash)throw Error('controller source bundle changed');
 const parsed=parseScientificBundle(source,{taskClass:'execution',experimentId:s.sourceExperimentId,configurationHash:s.configurationHash},s.runtime.codeRevision);
 const p=plan?.Parameters;
 if(plan?.SchemaVersion!=='14B.epoch-plan.2'||plan.CampaignId!==s.campaign||!id(p?.EpochId)||!id(p?.ExperimentId)||
  p.ConfigurationHash!==s.configurationHash||!hash(p.ExecutionProfileHash)||!integer(p.DistinguishedBits,1,32)||
  plan.MaximumConcurrentWorkers!==s.maximumWorkers||plan.MaximumTotalStarts!==s.maximumStarts||plan.DeadlineUnixSeconds!==s.deadline)
  throw Error('epoch outside frozen controller source');
 const bundle={...parsed.bundle,experiment_id:p.ExperimentId,settings:{...parsed.bundle.settings,distinguished_bits:p.DistinguishedBits}};
 const bytes=Buffer.from(JSON.stringify(bundle));
 parseScientificBundle(bytes,{taskClass:'execution',experimentId:p.ExperimentId,configurationHash:s.configurationHash},s.runtime.codeRevision);
 const sha256=contentHash(bytes);return {bytes,key:`adaptive/${s.campaign}/${p.EpochId}/inputs/${sha256.slice(7)}.json`,sha256};
}
