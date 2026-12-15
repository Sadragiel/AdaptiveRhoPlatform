import {contentHash} from './cloud-worker-contract.js';
import {isDeepStrictEqual} from 'node:util';
import {parseAdaptiveRegistryDeployment,parseAdaptiveRegistryProfile,type AdaptiveRegistryDeploymentProfile} from './adaptive-registered-hosts.js';
import {parseAdaptiveCompletionProfile} from './adaptive-completion-host.js';

const encode=(v:unknown)=>JSON.stringify(v),hash=(v:unknown)=>contentHash(Buffer.from(encode(v))),
 retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'},get=(id:string,attribute='Arn')=>({'Fn::GetAtt':[id,attribute]}),ref=(id:string)=>({Ref:id});
export const adaptiveReleaseHosts=['controller','gateway','watchdog','completion'] as const;
type Host=typeof adaptiveReleaseHosts[number];
const label=(s:string)=>s[0].toUpperCase()+s.slice(1),name=(role:Host)=>'adaptive-rho-dev-adaptive-'+role;
const handler=(role:Host)=>'adaptive_rho.adaptive_host_ric.'+(role==='completion'?'completion':'registered_'+role)+'_handler';
const timeout=(role:Host)=>role==='gateway'?15:role==='watchdog'?55:120;
export const adaptiveConfiguredHostIds=Object.freeze(['AdaptiveGatewayOperationalVersion',
 ...(['controller','watchdog','completion'] as const).flatMap(role=>['Role','Log','Function','OperationalVersion'].map(s=>'Adaptive'+label(role)+s))]);

function validate(p:AdaptiveRegistryDeploymentProfile,image:string){
 p=parseAdaptiveRegistryDeployment(encode(p),hash(p)) as AdaptiveRegistryDeploymentProfile;
 if(p.schemaVersion!=='14B.adaptive-registry-deployment.2'||p.executionEnvironment!=='aws'||
  typeof image!=='string'||image.length!==71||!/^sha256:[a-f0-9]{64}$/.test(image))throw Error('reviewed AWS deployment profile and platform digest required');
 return p;
}
/** No own/peer version in these environment values. Completion output provenance
 * names the actual host platform digest, not the worker or OCI index digest. */
export function adaptiveHostReleaseEnvironment(role:Host,p:AdaptiveRegistryDeploymentProfile,image:string){
 p=validate(p,image);if(!adaptiveReleaseHosts.includes(role))throw Error('unknown adaptive host');
 const completion={schemaVersion:'14B.adaptive-completion-profile.1',account:p.runtime.cluster.split(':')[4],parents:[p.parentCampaign],producerImageDigest:image,
  runtimeHash:hash(p.runtime),runtimeInventoryHash:p.runtimeInventoryHash,validatorSourceHash:p.validatorSourceHash,executionEnvironment:'aws'},
  value=role==='completion'?parseAdaptiveCompletionProfile(encode(completion),hash(completion)):p,
  key=role==='completion'?'ADAPTIVE_RHO_COMPLETION_PROFILE':'ADAPTIVE_RHO_REGISTRY_PROFILE',env={[key]:encode(value),[key+'_HASH']:hash(value)};
 if(Object.entries(env).reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v),0)>4096)throw Error('Lambda environment byte limit exceeded');
 return env;
}

/** First subphase of the grouped OPERATIONAL proposal, NOT an AWS entry point.
 * Immutable versions can now be published without a self-reference cycle.
 * All four functions remain concurrency0, new roles can only write own logs;
 * the original watchdog continues, old alias stays on the foundation version.
 * Runtime privileges, schedules, workflow and activation belong to cutover. */
export function patchAdaptiveConfiguredHosts(baseline:any,baselineHash:string,p:AdaptiveRegistryDeploymentProfile,image:string){
 p=validate(p,image);
 if(hash(baseline)!==baselineHash||!baseline?.Resources)throw Error('unreviewed configured-host baseline');
 const r=baseline.Resources,g=r.AdaptiveGatewayFunction,account=p.runtime.cluster.split(':')[4],next=structuredClone(baseline),
  tags=g?.Properties?.Tags;
 if(g?.Properties?.FunctionName!==name('gateway')||g.Properties.PackageType!=='Image'||g.Properties.ReservedConcurrentExecutions!==0||
  Object.keys(g.Properties.Environment?.Variables??{}).length||r.AdaptiveGatewayAlias?.Properties?.Name!=='worker-ingress'||
  encode(r.AdaptiveGatewayAlias.Properties.FunctionVersion)!==encode(get('AdaptiveGatewayFoundationVersion','Version'))||
  r.AdaptiveWorkerRole?.Properties?.RoleName!=='adaptive-rho-dev-adaptive-worker'||
  r.WatchdogScheduleC50FCB48?.Properties?.Name!=='adaptive-rho-dev-execution-watchdog-tick'||
  r.ExecutionCluster?.Properties?.ClusterName!=='adaptive-rho-dev-execution'||!Array.isArray(tags))throw Error('foundation is not unchanged/inert');
 const repo=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${image}`,added:Record<string,any>={};
 for(const role of adaptiveReleaseHosts){
  const stem='Adaptive'+label(role),env=adaptiveHostReleaseEnvironment(role,p,image);
  if(role==='gateway'){
   next.Resources.AdaptiveGatewayFunction.Properties.Code={ImageUri:repo};
   next.Resources.AdaptiveGatewayFunction.Properties.Environment={Variables:env};
  }else{
   added[stem+'Role']={Type:'AWS::IAM::Role',Properties:{RoleName:name(role),Tags:structuredClone(tags),
    AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'sts:AssumeRole',Principal:{Service:'lambda.amazonaws.com'}}]},
    Policies:[{PolicyName:'AdaptiveConfiguredHostLogsOnly',PolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',
     Action:['logs:CreateLogStream','logs:PutLogEvents'],Resource:`arn:aws:logs:us-east-1:${account}:log-group:/adaptive-rho/dev/adaptive-${role}:log-stream:*`,
     Condition:{StringEquals:{'aws:RequestedRegion':'us-east-1'}}}]}}]}};
   added[stem+'Log']={Type:'AWS::Logs::LogGroup',...retain,Properties:{LogGroupName:'/adaptive-rho/dev/adaptive-'+role,RetentionInDays:7,Tags:structuredClone(tags)}};
   added[stem+'Function']={Type:'AWS::Lambda::Function',...retain,Properties:{FunctionName:name(role),PackageType:'Image',Code:{ImageUri:repo},
    Architectures:['x86_64'],Role:get(stem+'Role'),ImageConfig:{EntryPoint:['/usr/local/bin/python3.12','-m','awslambdaric'],Command:[handler(role)],WorkingDirectory:'/app'},
    MemorySize:512,Timeout:timeout(role),EphemeralStorage:{Size:512},ReservedConcurrentExecutions:0,Environment:{Variables:env},
    LoggingConfig:{LogGroup:ref(stem+'Log')},Tags:structuredClone(tags)}};
  }
  added[stem+'OperationalVersion']={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref(stem+'Function'),
   Description:'Configured adaptive host; disabled until separately reviewed operational cutover'}};
 }
 const names=new Set(Object.values(r).flatMap((v:any)=>Object.values(v.Properties??{}).filter(x=>typeof x==='string')));
 for(const[id,value]of Object.entries(added)){
  if(Object.hasOwn(r,id)||['FunctionName','RoleName','LogGroupName'].some(k=>typeof value.Properties[k]==='string'&&names.has(value.Properties[k])))throw Error('configured host already exists');
  next.Resources[id]=value;
 }
 if(encode(Object.keys(added).sort())!==encode([...adaptiveConfiguredHostIds].sort()))throw Error('configured-host inventory drift');
 return {template:next,added:[...adaptiveConfiguredHostIds],modified:['AdaptiveGatewayFunction'],removed:[],
  hostProfileHash:hash(p),runtimePermissionsEnabled:false,watchdogChanged:false,parentChanged:false,launchAuthorized:false};
}

function inspectConfiguredHost(p:AdaptiveRegistryDeploymentProfile,image:string,snapshots:Record<Host,{function:any;concurrency:any}>,role:Host,
 expectedVersion?:string){
 const account=p.runtime.cluster.split(':')[4],s=snapshots[role],c=s?.function?.Configuration,v=c?.Version;
  if(typeof v!=='string'||v.length>9||!/^[1-9][0-9]*$/.test(v)||/[\r\n]/.test(v)||
   c.FunctionArn!==`arn:aws:lambda:us-east-1:${account}:function:${name(role)}:${v}`||c.FunctionName!==name(role)||
   c.Role!==`arn:aws:iam::${account}:role/${name(role)}`||c.State!=='Active'||c.LastUpdateStatus!=='Successful'||
   c.PackageType!=='Image'||encode(c.Architectures)!=='["x86_64"]'||c.MemorySize!==512||c.Timeout!==timeout(role)||
   s.concurrency?.ReservedConcurrentExecutions!==0||c.ImageConfigResponse?.Error||
   !isDeepStrictEqual(c.ImageConfigResponse?.ImageConfig,{EntryPoint:['/usr/local/bin/python3.12','-m','awslambdaric'],Command:[handler(role)],WorkingDirectory:'/app'})||
   !isDeepStrictEqual(c.Environment?.Variables,adaptiveHostReleaseEnvironment(role,p,image))||c.Environment?.Error||
   s.function.Code?.ResolvedImageUri!==`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${image}`)
   throw Error('configured host readback drift: '+role);
 if(expectedVersion!==undefined&&v!==expectedVersion)throw Error('configured host overlay version drift: '+role);
 return v;
}

/** Pure post-publication gate. Inputs must be fresh SDK GetFunction(qualifier)
 * and GetFunctionConcurrency responses, never values predicted before deploy.
 * No new version is inferred from the existing foundation's version1. */
export function inspectAdaptiveConfiguredHosts(p:AdaptiveRegistryDeploymentProfile,image:string,
 snapshots:Record<Host,{function:any;concurrency:any}>){
 p=validate(p,image);const account=p.runtime.cluster.split(':')[4],versions:Partial<Record<Host,string>>={};
 if(Object.keys(snapshots).sort().join('|')!==[...adaptiveReleaseHosts].sort().join('|'))throw Error('incomplete host readback');
 for(const role of adaptiveReleaseHosts)versions[role]=inspectConfiguredHost(p,image,snapshots,role);
 const profile={...p,schemaVersion:'14B.adaptive-registry-profile.1' as const,
  controller:{functionVersion:versions.controller!,executionName:p.controller.executionName},
  gateway:{roleId:p.gateway.roleId,functionVersion:versions.gateway!,urlDomain:p.gateway.urlDomain},watchdog:{functionVersion:versions.watchdog!}};
 return {schemaVersion:'14B.adaptive-configured-host-readback.1',profile:parseAdaptiveRegistryProfile(encode(profile),hash(profile)),
  completionFunctionArn:`arn:aws:lambda:us-east-1:${account}:function:${name('completion')}:${versions.completion}`,
  producerImageDigest:image,versions,allConcurrencyZero:true,launchAuthorized:false};
}

/** Active-baseline exception for the separately reviewed watchdog-only repair.
 * The immutable controller profile remains historical, while the exact live
 * watchdog version/image is verified as a post-activation safety overlay. */
export function inspectAdaptiveConfiguredHostsWithWatchdogOverlay(p:AdaptiveRegistryDeploymentProfile,image:string,
 snapshots:Record<Host,{function:any;concurrency:any}>,overlay:{version:string;imageDigest:string;historicalVersion:string}){
 p=validate(p,image);validate(p,overlay.imageDigest);
 for(const version of [overlay.version,overlay.historicalVersion])if(!/^[1-9][0-9]{0,8}$/.test(version))throw Error('invalid watchdog overlay version');
 const account=p.runtime.cluster.split(':')[4],versions:Partial<Record<Host,string>>={};
 if(Object.keys(snapshots).sort().join('|')!==[...adaptiveReleaseHosts].sort().join('|'))throw Error('incomplete host readback');
 for(const role of adaptiveReleaseHosts)versions[role]=inspectConfiguredHost(p,role==='watchdog'?overlay.imageDigest:image,snapshots,role,
  role==='watchdog'?overlay.version:undefined);
 const profile={...p,schemaVersion:'14B.adaptive-registry-profile.1' as const,
  controller:{functionVersion:versions.controller!,executionName:p.controller.executionName},
  gateway:{roleId:p.gateway.roleId,functionVersion:versions.gateway!,urlDomain:p.gateway.urlDomain},watchdog:{functionVersion:overlay.historicalVersion}};
 return {schemaVersion:'14B.adaptive-configured-host-readback.1',profile:parseAdaptiveRegistryProfile(encode(profile),hash(profile)),
  completionFunctionArn:`arn:aws:lambda:us-east-1:${account}:function:${name('completion')}:${versions.completion}`,
  producerImageDigest:image,versions,allConcurrencyZero:true,launchAuthorized:false,
  postActivationWatchdog:{version:versions.watchdog!,imageDigest:overlay.imageDigest}};
}
