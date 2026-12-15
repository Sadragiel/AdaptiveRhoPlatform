import {readFile,readdir,mkdir,mkdtemp,writeFile,stat} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import {parseScientificBundle,type BundleFile} from './scientific-worker.js';
import {parseAdaptiveDispatch} from './adaptive-task-lifecycle.js';
import {runAdaptiveWorkerProcess,AdaptiveProgressRejected,type ProgressSink} from './adaptive-worker-process.js';

const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v)));
const integer=(n:unknown,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&(n as number)>=min&&(n as number)<=max;
const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('unexpected adaptive worker fields');};
export interface AdaptiveWorkerRuntime {
  dotnet:string;dll:string;workspaceRoot:string;pins:Readonly<Record<string,string>>;endpoint:string;
}
export interface AdaptiveWorkerInput {
  dispatch:string;session:string;taskId:string;input:Uint8Array;
  progressIntervalMilliseconds:number;maximumSamples:number;
}
/** Trusted host ports, not request fields. Production must independently bind ECS
 * identity/live funding and use an authenticated durable progress sink. */
export interface AdaptiveWorkerPorts {
  guard:(signal:AbortSignal)=>Promise<void>; publish:ProgressSink;
  /** Local fault investigation only; prohibited with the AWS endpoint. Not an ACK. */
  localAudit?:ProgressSink;
}

/** The same installed-runtime check is used before computation and by the
 * network-disabled container self-test. Image identity is separately pinned. */
export async function inspectAdaptiveWorkerRuntime(runtime:AdaptiveWorkerRuntime) {
  if(![runtime.dotnet,runtime.dll,runtime.workspaceRoot].every(isAbsolute)||basename(runtime.dll)!=='AdaptiveRho.Worker.dll')throw Error('invalid adaptive runtime paths');
  const names=Object.keys(runtime.pins).sort(),runtimeFile=(n:string)=>n.endsWith('.dll')||n.endsWith('.deps.json')||n.endsWith('.runtimeconfig.json');
  if(!['AdaptiveRho.Worker.dll','AdaptiveRho.Parallel.dll','AdaptiveRho.Worker.deps.json','AdaptiveRho.Worker.runtimeconfig.json'].every(n=>names.includes(n))||
    names.some(n=>basename(n)!==n||!runtimeFile(n)||!/^sha256:[a-f0-9]{64}$/.test(runtime.pins[n])||runtime.pins[n].length!==71)||
    JSON.stringify(names)!==JSON.stringify((await readdir(dirname(runtime.dll))).filter(runtimeFile).sort()))throw Error('adaptive runtime inventory mismatch');
  for(const name of names)if(contentHash(await readFile(join(dirname(runtime.dll),name)))!==runtime.pins[name])throw Error('adaptive runtime hash mismatch');
  return {names,sha256:hash(Object.fromEntries(names.map(n=>[n,runtime.pins[n]])))};
}

export function validateAdaptiveProgress(canonical:string,dispatch:string,taskId:string) {
  if(Buffer.byteLength(canonical)>8192)throw Error('oversized adaptive progress');
  const d=parseAdaptiveDispatch(dispatch),r=JSON.parse(canonical);
  exact(r,['TaskId','GeneratedAtUnixMilliseconds','Progress']);
  exact(r.Progress,['PlanHash','Token','Fence','Partition','LogicalPartitions','Telemetry']);
  const p=r.Progress,t=p.Telemetry;
  exact(t,['Sequence','ExperimentId','ConfigurationHash','ElapsedSeconds','Steps','SubmittedPoints','QueueDepth','QueueCapacity',
    'LeaseRetries','Failures','InformativeCollisions','UninformativeCollisions','MemoryBytes','StoreSubmissions','StoreLatencyMilliseconds','Final']);
  if(r.TaskId!==taskId||p.PlanHash!==d.planHash||p.Token!==d.token||p.Fence!==d.fence||
    p.Partition!==d.partition||p.LogicalPartitions!==d.logicalPartitions||t.ExperimentId!==d.experimentId||t.ConfigurationHash!==d.configurationHash)
    throw new AdaptiveProgressRejected('scope','identity');
  if(!integer(r.GeneratedAtUnixMilliseconds,1))throw new AdaptiveProgressRejected('time','clock');
  if(!integer(t.Sequence,0,127)||typeof t.Final!=='boolean')throw new AdaptiveProgressRejected('scope','sequence-final');
  if(!integer(t.QueueCapacity,1,2147483647)||t.QueueDepth>t.QueueCapacity)throw new AdaptiveProgressRejected('counters','queue');
  if(!['ElapsedSeconds','StoreLatencyMilliseconds'].every(k=>typeof t[k]==='number'&&Number.isFinite(t[k])&&t[k]>=0)||t.ElapsedSeconds===0)
    throw new AdaptiveProgressRejected('counters','duration');
  if(!['Steps','SubmittedPoints','QueueDepth','LeaseRetries','Failures','InformativeCollisions','UninformativeCollisions','MemoryBytes','StoreSubmissions'].every(k=>integer(t[k])))
    throw new AdaptiveProgressRejected('counters','integers');
  if(!['SubmittedPoints','QueueDepth','LeaseRetries','Failures','InformativeCollisions','UninformativeCollisions'].every(k=>integer(t[k],0,2147483647)))
    throw new AdaptiveProgressRejected('counters','integers');
  // The child emits .NET JSON; do not normalize/relabel it before acknowledging.
  return r;
}

/** Same ordering/counter rules at the private pipe and durable ingress. */
export function validateAdaptiveProgressOrder(report:any,latest:any|undefined,maximumSamples:number,nowMilliseconds:number,deadline:number) {
  const t=report.Progress.Telemetry,sequence=latest?latest.Progress.Telemetry.Sequence+1:0;
  if(latest?.Progress.Telemetry.Final||t.Sequence!==sequence||sequence>=maximumSamples)throw new AdaptiveProgressRejected('sequence');
  if(report.GeneratedAtUnixMilliseconds>nowMilliseconds+2000||report.GeneratedAtUnixMilliseconds>=deadline*1000||
    (latest&&report.GeneratedAtUnixMilliseconds<latest.GeneratedAtUnixMilliseconds))throw new AdaptiveProgressRejected('time');
  if(latest&&(t.ElapsedSeconds<=latest.Progress.Telemetry.ElapsedSeconds||
    ['Steps','SubmittedPoints','LeaseRetries','Failures','InformativeCollisions','UninformativeCollisions','StoreSubmissions','StoreLatencyMilliseconds']
      .some(k=>t[k]<latest.Progress.Telemetry[k])))throw new AdaptiveProgressRejected('counters');
}

export async function runAdaptiveScientificWorker(runtime:AdaptiveWorkerRuntime,work:AdaptiveWorkerInput,
  ports:AdaptiveWorkerPorts,signal:AbortSignal) {
  runtime={...runtime,pins:{...runtime.pins}};work={...work,input:Buffer.from(work.input)};
  if(runtime.endpoint==='aws'&&ports.localAudit)throw Error('raw progress audit is local-only');
  if(![runtime.dotnet,runtime.dll,runtime.workspaceRoot].every(isAbsolute)||basename(runtime.dll)!=='AdaptiveRho.Worker.dll'||
    (runtime.endpoint!=='aws'&&!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(runtime.endpoint))||/[\r\n]/.test(runtime.endpoint)||
    !integer(work.progressIntervalMilliseconds,100,60000)||!integer(work.maximumSamples,2,128))throw Error('invalid adaptive worker runtime');
  const d=parseAdaptiveDispatch(work.dispatch),s=JSON.parse(work.session),p=s.Campaign?.Boundary?.Plan;
  const ticket=s.Campaign?.Starts?.find((t:any)=>t.Token===d.token),binding=s.Tasks?.find((t:any)=>t.Token===d.token);
  const now=()=>Math.floor(Date.now()/1000);
  if(!p||s.SchemaVersion!=='14B.adaptive-session.2'||s.Cancelled||s.Campaign.Boundary.Stopped||s.Campaign.Boundary.Pending!==null||
    p.CampaignId!==d.campaign||hash(p)!==d.planHash||p.Parameters.ExecutionProfileHash!==d.executionProfileHash||
    p.Parameters.ConfigurationHash!==d.configurationHash||p.Parameters.ExperimentId!==d.experimentId||p.Parameters.EpochId!==d.epochId||
    p.LogicalPartitions!==d.logicalPartitions||!ticket||ticket.TaskStopped||ticket.Outcome!==0||ticket.Fence!==d.fence||ticket.PlanHash!==d.planHash||
    ticket.EpochId!==d.epochId||ticket.Partition!==d.partition||!binding||binding.Fence!==d.fence||binding.TaskId!==work.taskId||
    typeof work.taskId!=='string'||!work.taskId.startsWith(d.runtime.cluster.replace(':cluster/',':task/')+'/')||
    !/\/[a-f0-9]{32}$/.test(work.taskId)||/[\r\n]/.test(work.taskId)||d.deadline<=now()||d.deadline>p.DeadlineUnixSeconds||
    work.input.byteLength!==d.input.bytes||contentHash(work.input)!==d.input.sha256)throw Error('adaptive worker scope mismatch');
  const parsed=parseScientificBundle(work.input,{taskClass:'execution',experimentId:d.experimentId,configurationHash:d.configurationHash},d.runtime.codeRevision);
  if(parsed.bundle.settings.distinguished_bits!==p.Parameters.DistinguishedBits)throw Error('adaptive input/profile mismatch');
  const {names}=await inspectAdaptiveWorkerRuntime(runtime);
  if(runtime.pins['AdaptiveRho.Worker.dll']!==d.runtime.workerDllSha256)throw Error('adaptive runtime inventory mismatch');
  await ports.guard(signal);signal.throwIfAborted();
  await mkdir(runtime.workspaceRoot,{recursive:true});const workspace=await mkdtemp(join(runtime.workspaceRoot,'adaptive-'));
  await mkdir(join(workspace,'artifacts/input'),{recursive:true});
  for(const [name,bytes]of [['context',parsed.contextBytes],['policy',parsed.policyBytes]]as const)
    await writeFile(join(workspace,`artifacts/input/${name}.json`),bytes,{flag:'wx'});
  const settings={schema_version:'1.0.0',runner_version:'step14a.1',experiment_id:d.experimentId,
    context_path:'artifacts/input/context.json',selected_policy_path:'artifacts/input/policy.json',expected_policy_sha256:parsed.bundle.policy.sha256,
    output_root:'artifacts/output',worker_count:1,...parsed.bundle.settings,batch_size:p.Parameters.BatchSize,queue_capacity:8,
    lease_milliseconds:30000,max_lease_attempts:Math.min(3,p.Parameters.RestartLimit),durable_store:false};
  const assignment={SchemaVersion:'14B.adaptive-worker-assignment.1',State:s,Token:d.token,Fence:d.fence,TaskId:work.taskId,
    PlanHash:d.planHash,ExecutionProfileHash:d.executionProfileHash,DeadlineUnixSeconds:d.deadline,
    ProgressIntervalMilliseconds:work.progressIntervalMilliseconds,MaximumSamples:work.maximumSamples};
  const assignmentText=JSON.stringify(assignment);if(Buffer.byteLength(assignmentText)>262144)throw Error('adaptive assignment oversized');
  await writeFile(join(workspace,'run.json'),JSON.stringify(settings),{flag:'wx'});
  await writeFile(join(workspace,'assignment.json'),assignmentText,{flag:'wx'});
  const timeout=Math.min(d.runtime.taskSeconds,d.deadline-Math.ceil(Date.now()/1000));if(timeout<1)throw Error('adaptive worker deadline elapsed');
  let latest:any,latestCanonical:string|undefined;
  const publish:ProgressSink=async(canonical,token)=>{
    if(ports.localAudit)await ports.localAudit(canonical,token);
    const report=validateAdaptiveProgress(canonical,work.dispatch,work.taskId),t=report.Progress.Telemetry;
    validateAdaptiveProgressOrder(report,latest,work.maximumSamples,Date.now(),d.deadline);
    await ports.guard(token);await ports.publish(canonical,token);
    latest=report;latestCanonical=canonical;
  };
  await runAdaptiveWorkerProcess({executable:runtime.dotnet,args:[runtime.dll,'run-adaptive',join(workspace,'run.json'),
    '--workspace',workspace,'--timeout-seconds',String(timeout),'--assignment',join(workspace,'assignment.json'),
    '--code-revision',d.runtime.codeRevision,'--dynamodb',runtime.endpoint],cwd:workspace,timeoutMilliseconds:timeout*1000,signal},publish);
  signal.throwIfAborted();if(!latest?.Progress.Telemetry.Final||!latestCanonical)throw Error('adaptive final observation absent');
  const files:Record<string,BundleFile>={};
  for(const name of ['result.json','manifest.json','runtime.json']){
    const path=join(workspace,'artifacts/output',name);if((await stat(path)).size>1048576)throw Error('adaptive result oversized');
    const bytes=await readFile(path);files[name]={base64:bytes.toString('base64'),sha256:contentHash(bytes)};
  }
  const result=Buffer.from(JSON.stringify({schemaVersion:'14B.adaptive-result.1',dispatchHash:contentHash(Buffer.from(work.dispatch)),taskId:work.taskId,
    assignmentHash:contentHash(Buffer.from(assignmentText)),runtimeInventoryHash:hash(Object.fromEntries(names.map(n=>[n,runtime.pins[n]]))),
    finalObservation:{base64:Buffer.from(latestCanonical).toString('base64'),sha256:contentHash(Buffer.from(latestCanonical))},files}));
  return {result,workspace,assignmentHash:contentHash(Buffer.from(assignmentText))};
}
