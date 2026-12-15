import {contentHash} from './cloud-worker-contract.js';
import {verifyAdaptiveResult,type AdaptiveResultExpectation} from './adaptive-result.js';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import type {AdaptiveSessionStore} from './adaptive-session-store.js';
import type {AdaptiveEquation,AdaptiveEquationVerifier} from './adaptive-equation-process.js';

const hash=(s:string)=>contentHash(Buffer.from(s));
const digest=(x:unknown)=>hash(JSON.stringify(x));
const isHash=(x:unknown):x is string=>typeof x==='string'&&x.length===71&&/^sha256:[a-f0-9]{64}$/.test(x);
const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('unexpected adaptive acceptance fields');};
export interface AdaptiveResultLocator {key:string;version:string;sha256:string;bytes:number}
export interface AdaptiveAcceptance {
  schemaVersion:'14B.adaptive-acceptance.1';campaign:string;token:string;fence:number;epochId:string;
  planHash:string;partition:number;logicalPartitions:number;experimentId:string;configurationHash:string;
  executionProfileHash:string;dispatchHash:string;taskId:string;assignmentHash:string;runtimeInventoryHash:string;
  input:{key:string;version:string;sha256:string;bytes:number};result:AdaptiveResultLocator;
  finalObservationHash:string;validatorSourceHash:string;equation:AdaptiveEquation;
}
/** Trusted collector-only insert-once storage. Worker IAM must never write here. */
export interface AdaptiveAcceptanceStore {
  read(campaign:string,token:string,signal:AbortSignal):Promise<string|null>;
  putOnce(campaign:string,token:string,canonical:string,signal:AbortSignal):Promise<void>;
}
type Sessions=Pick<AdaptiveSessionStore,'inspect'|'apply'>;

function equation(e:AdaptiveEquation,inputHash:string,resultHash:string) {
  exact(e,['schemaVersion','inputHash','resultHash','contextId','datasetSplit','regime','equationVerified','discreteLog']);
  if(e.schemaVersion!=='14B.adaptive-equation.1'||e.inputHash!==inputHash||e.resultHash!==resultHash||
    typeof e.contextId!=='string'||!e.contextId||e.contextId.length>256||!['train','validation','test'].includes(e.datasetSplit)||
    e.regime!=='bounded-weierstrass-pq4096'||typeof e.equationVerified!=='boolean'||
    (e.equationVerified?(typeof e.discreteLog!=='string'||!/^(0|[1-9][0-9]{0,3})$/.test(e.discreteLog)||/[\r\n]/.test(e.discreteLog)):e.discreteLog!==null))
    throw Error('invalid adaptive equation proof');
}

/** Host boundary, NOT a public Lambda/API. Inputs, expectation and locator must
 * come from a trusted, version-pinned inbox, never solely from a worker body. */
export async function collectAdaptiveResult(sessions:Sessions,receipts:AdaptiveAcceptanceStore,verifier:AdaptiveEquationVerifier,
  input:Uint8Array,output:Uint8Array,expectation:AdaptiveResultExpectation,locator:AdaptiveResultLocator,
  signal:AbortSignal,clock=()=>Math.floor(Date.now()/1000)) {
  input=Buffer.from(input);output=Buffer.from(output);expectation=structuredClone(expectation);locator=structuredClone(locator);
  const d=parseAdaptiveDispatch(expectation.dispatch),proof=verifyAdaptiveResult(input,output,expectation);
  exact(locator,['key','version','sha256','bytes']);
  if(locator.key!==`adaptive/${d.campaign}/${d.epochId}/results/${d.token}/${expectation.resultHash.slice(7)}.json`||
    typeof locator.version!=='string'||!locator.version||locator.version==='null'||locator.version.length>1024||/[\r\n]/.test(locator.version)||
    locator.sha256!==expectation.resultHash||locator.bytes!==output.byteLength||!isHash(verifier.sourceHash))throw Error('unbound adaptive publication');
  const bound=(canonical:string)=>{
    const s=JSON.parse(canonical),p=s.Campaign.Boundary.Plan,t=s.Campaign.Starts.find((x:any)=>x.Token===d.token),b=s.Tasks.find((x:any)=>x.Token===d.token);
    if(s.SchemaVersion!=='14B.adaptive-session.2'||p.CampaignId!==d.campaign||!t||t.Fence!==d.fence||t.PlanHash!==d.planHash||
      t.Partition!==d.partition||t.EpochId!==d.epochId||!t.TaskStopped||t.Outcome===2||
      !b||b.Fence!==d.fence||b.TaskId!==expectation.taskId||
      s.Campaign.Starts.some((x:any)=>x.EpochId===d.epochId&&x.Partition===d.partition&&x.Fence>d.fence))throw Error('adaptive result is not a stopped fenced owner');
    const existing=s.Results.find((r:any)=>r.Token===d.token);
    if(!existing&&(digest(p)!==d.planHash||s.Campaign.Closures.some((c:any)=>c.EpochId===d.epochId)))throw Error('adaptive result epoch is no longer open');
    return {s,p,t,existing};
  };
  bound((await sessions.inspect(d.campaign,signal)).canonical);
  const math=await verifier.verify(input,output,signal);equation(math,d.input.sha256,expectation.resultHash);
  const context=JSON.parse(Buffer.from(JSON.parse(Buffer.from(input).toString('utf8')).context.base64,'base64').toString('utf8'));
  if(math.equationVerified!==proof.reportedVerified||math.discreteLog!==proof.discreteLog||
    math.contextId!==context.context_id||math.datasetSplit!==context.split)throw Error('independent adaptive equation disagrees');
  const receipt:AdaptiveAcceptance={schemaVersion:'14B.adaptive-acceptance.1',campaign:d.campaign,token:d.token,fence:d.fence,
    epochId:d.epochId,planHash:d.planHash,partition:d.partition,logicalPartitions:d.logicalPartitions,experimentId:d.experimentId,
    configurationHash:d.configurationHash,executionProfileHash:d.executionProfileHash,dispatchHash:hash(expectation.dispatch),taskId:expectation.taskId,
    assignmentHash:expectation.assignmentHash,runtimeInventoryHash:expectation.runtimeInventoryHash,input:d.input,result:locator,
    finalObservationHash:expectation.finalObservationHash,validatorSourceHash:verifier.sourceHash,equation:math};
  const canonical=JSON.stringify(receipt),receiptHash=hash(canonical);
  const prior=await receipts.read(d.campaign,d.token,signal);
  if(prior!==null&&prior!==canonical)throw Error('conflicting adaptive acceptance receipt');
  if(prior===null){
    try{await receipts.putOnce(d.campaign,d.token,canonical,signal);}
    catch(error){
      // AccessDenied is never suppressed as a successful repair/reconciliation.
      if(String((error as Error).name).includes('AccessDenied'))throw error;
      if(await receipts.read(d.campaign,d.token,signal)!==canonical)throw error;
    }
  }
  if(await receipts.read(d.campaign,d.token,signal)!==canonical)throw Error('adaptive receipt persistence unconfirmed');
  const before=await sessions.inspect(d.campaign,signal),{s,p,existing}=bound(before.canonical);
  const matches=(r:any)=>r?.Outcome===1&&r.Fence===d.fence&&r.PlanHash===d.planHash&&r.ArtifactHash===receiptHash;
  if(existing){if(!matches(existing))throw Error('conflicting adaptive terminal receipt');return {receipt,receiptHash,replayed:true};}
  const now=clock();if(!Number.isSafeInteger(now)||now<s.LastObservedUnixSeconds)throw Error('adaptive collector clock regressed');
  try{
    await sessions.apply(d.campaign,{RequestId:`accept-${d.token}`,ExpectedRevision:s.Revision,Operation:'result',
      ExpectedPlanHash:digest(p),NowUnixSeconds:now,Token:d.token,Fence:d.fence,Succeeded:true,ArtifactHash:receiptHash},signal);
  }catch(error){
    if(String((error as Error).name).includes('AccessDenied'))throw error;
    const after=bound((await sessions.inspect(d.campaign,signal)).canonical);
    if(!matches(after.existing))throw error; // No retry, new command or inferred success.
  }
  const after=bound((await sessions.inspect(d.campaign,signal)).canonical);
  if(!matches(after.existing))throw Error('adaptive acceptance commit unconfirmed');
  return {receipt,receiptHash,replayed:false};
}

/** Validated read-only entry point. No closure, funding or execution side effect. */
export async function inspectAdaptiveCampaignReport(sessions:Pick<Sessions,'inspect'>,receipts:AdaptiveAcceptanceStore,campaign:string,signal:AbortSignal) {
  const before=await sessions.inspect(campaign,signal),s=JSON.parse(before.canonical),accepted=new Map<string,string>();
  for(const t of s.Campaign.Starts.filter((t:any)=>t.Outcome===1)){
    const raw=await receipts.read(campaign,t.Token,signal);
    if(raw===null)throw Error('adaptive accepted result receipt absent');accepted.set(t.Token,raw);
  }
  const report=adaptiveCampaignReport(before.canonical,accepted);
  if((await sessions.inspect(campaign,signal)).digest!==before.digest)throw Error('adaptive report snapshot changed');
  return report;
}

/** Session has already passed the actual C# inspect validator. This read-only
 * report neither closes epochs nor chooses replacements/admission decisions. */
export function adaptiveCampaignReport(canonicalSession:string,accepted:ReadonlyMap<string,string>) {
  if(Buffer.byteLength(canonicalSession)>262144)throw Error('adaptive session oversized');
  const s=JSON.parse(canonicalSession),c=s.Campaign,p=c?.Boundary?.Plan;
  if(s.SchemaVersion!=='14B.adaptive-session.2'||!p||!Array.isArray(c.Starts)||c.Starts.length>16||
    !Array.isArray(c.Closures)||c.Closures.length<1||c.Closures.length>4||!Array.isArray(s.Results)||!Array.isArray(s.Tasks)||
    c.Starts.some((t:any)=>!t.TaskStopped||![1,2].includes(t.Outcome))||
    !c.Closures.some((e:any)=>e.EpochId===p.Parameters.EpochId)||
    c.Starts.some((t:any)=>!c.Closures.some((e:any)=>e.EpochId===t.EpochId)))throw Error('adaptive campaign is not terminal');
  const successes=c.Starts.filter((t:any)=>t.Outcome===1);
  if(accepted.size!==successes.length)throw Error('missing or extra adaptive acceptance receipts');
  const attempts=c.Starts.map((t:any)=>{
    const result=s.Results.find((r:any)=>r.Token===t.Token),task=s.Tasks.find((b:any)=>b.Token===t.Token);
    if(!result||result.Fence!==t.Fence||result.PlanHash!==t.PlanHash||result.Outcome!==t.Outcome||!isHash(result.ArtifactHash)||
      !task||task.Fence!==t.Fence)throw Error('adaptive attempt history mismatch');
    let acceptance:AdaptiveAcceptance|null=null;
    if(t.Outcome===1){
      const raw=accepted.get(t.Token);if(!raw||hash(raw)!==result.ArtifactHash)throw Error('adaptive acceptance not referenced by session');
      acceptance=JSON.parse(raw) as AdaptiveAcceptance;
      if(acceptance.schemaVersion!=='14B.adaptive-acceptance.1'||acceptance.campaign!==p.CampaignId||
        acceptance.token!==t.Token||acceptance.fence!==t.Fence||acceptance.epochId!==t.EpochId||
        acceptance.planHash!==t.PlanHash||acceptance.partition!==t.Partition||acceptance.taskId!==task.TaskId||
        acceptance.logicalPartitions!==p.LogicalPartitions||!isHash(acceptance.validatorSourceHash))throw Error('adaptive receipt history mismatch');
      equation(acceptance.equation,acceptance.input.sha256,acceptance.result.sha256);
    }
    return {token:t.Token,fence:t.Fence,epochId:t.EpochId,planHash:t.PlanHash,partition:t.Partition,taskId:task.TaskId,
      outcome:t.Outcome===1?'completed':'failed',stopped:true,reservedMicroUsd:t.ReservedMicroUsd,
      terminalEvidenceHash:result.ArtifactHash,acceptance};
  });
  const epochs=c.Closures.map((e:any)=>{
    const work=attempts.filter((a:any)=>a.epochId===e.EpochId);
    if(typeof e.Completed!=='boolean'||typeof e.Reason!=='string'||
      (e.Completed&&Array.from({length:p.LogicalPartitions},(_,i)=>i).some(i=>!work.some((a:any)=>a.partition===i&&a.outcome==='completed'))))
      throw Error('adaptive closure contradicts attempts');
    return {epochId:e.EpochId,completed:e.Completed,reason:e.Reason,attemptTokens:work.map((a:any)=>a.token)};
  });
  return {schemaVersion:'14B.adaptive-campaign-report.1',campaign:p.CampaignId,sessionHash:hash(canonicalSession),
    status:s.Cancelled||c.Boundary.Stopped||c.Boundary.Pending!==null||!epochs.at(-1).completed?'aborted':'completed',
    logicalPartitions:p.LogicalPartitions,attempts,epochs,reservedMicroUsd:attempts.reduce((sum:number,a:any)=>sum+a.reservedMicroUsd,0),
    reservationIsBilledCost:false,activeReservations:0};
}
