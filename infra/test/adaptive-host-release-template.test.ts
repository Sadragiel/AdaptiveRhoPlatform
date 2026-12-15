import test from 'node:test';
import assert from 'node:assert/strict';
import {launchFixture} from './fixtures/adaptive-launch.js';
import {encode,hash} from './fixtures/adaptive-admission.js';
import {adaptiveRegistryDeployment} from '../lib/adaptive-registered-hosts.js';
import {adaptiveFoundationResources} from '../lib/adaptive-foundation-template.js';
import {adaptiveReleaseHosts,adaptiveConfiguredHostIds,adaptiveHostReleaseEnvironment,patchAdaptiveConfiguredHosts,inspectAdaptiveConfiguredHosts,inspectAdaptiveConfiguredHostsWithWatchdogOverlay} from '../lib/adaptive-host-release-template.js';
const fixture=launchFixture(),account='000000000000',image='sha256:'+'9'.repeat(64);
async function setup(){
 const f=await fixture,p=adaptiveRegistryDeployment(f.envelope.profile);p.executionEnvironment='aws';
 const baseline:{Resources:Record<string,any>;Outputs:any}={Resources:{...adaptiveFoundationResources(account,{host:hash('old'),worker:p.runtime.imageDigest}),
  ExecutionCluster:{Type:'AWS::ECS::Cluster',Properties:{ClusterName:'adaptive-rho-dev-execution'}},
  WatchdogScheduleC50FCB48:{Type:'AWS::Events::Rule',Properties:{Name:'adaptive-rho-dev-execution-watchdog-tick',Targets:[{Id:'existing',Arn:'existing'}]}},
  ExistingWorkflow:{Type:'AWS::StepFunctions::StateMachine',Properties:{DefinitionString:'unchanged'}}},Outputs:{Existing:{Value:'unchanged'}}};
 return{f,p,baseline};
}
test('configured host phase changes one function and adds exactly 13; does not enable workloads',async()=>{
 const t=await setup(),r=patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),t.p,image);
 assert.deepEqual(r.added,adaptiveConfiguredHostIds);assert.deepEqual(r.modified,['AdaptiveGatewayFunction']);assert.deepEqual(r.removed,[]);
 assert.equal(r.added.length,13);assert.equal(r.launchAuthorized,false);assert.equal(r.runtimePermissionsEnabled,false);
 for(const[id,v]of Object.entries(t.baseline.Resources))if(id!=='AdaptiveGatewayFunction')assert.deepEqual(r.template.Resources[id],v);
 assert.deepEqual(r.template.Outputs,t.baseline.Outputs);
 const changed=structuredClone(r.template.Resources.AdaptiveGatewayFunction);
 changed.Properties.Code=t.baseline.Resources.AdaptiveGatewayFunction.Properties.Code;delete changed.Properties.Environment;
 assert.deepEqual(changed,t.baseline.Resources.AdaptiveGatewayFunction);
 for(const role of adaptiveReleaseHosts){const stem='Adaptive'+role[0].toUpperCase()+role.slice(1),fn=r.template.Resources[stem+'Function'];
  assert.equal(fn.Properties.ReservedConcurrentExecutions,0);
  assert.equal(fn.Properties.Code.ImageUri,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${image}`);
  assert.equal(encode(fn.Properties.Environment).includes('functionVersion'),false);
  assert.equal(r.template.Resources[stem+'OperationalVersion'].DeletionPolicy,'Retain');
  for(const policy of r.template.Resources[stem+'Role'].Properties.Policies)for(const s of policy.PolicyDocument.Statement){
   assert.deepEqual(s.Action,['logs:CreateLogStream','logs:PutLogEvents']);assert.ok(s.Resource.includes(`/adaptive-rho/dev/adaptive-${role}:log-stream:`));
  }
 }
});
test('configured template dependency graph has no own-version or peer-version cycle',async()=>{
 const t=await setup(),r=patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),t.p,image).template.Resources,edges=new Map<string,Set<string>>();
 const collect=(v:any,s:Set<string>)=>{if(!v||typeof v!=='object')return;if(v.Ref&&r[v.Ref])s.add(v.Ref);
  if(v['Fn::GetAtt']&&r[v['Fn::GetAtt'][0]])s.add(v['Fn::GetAtt'][0]);for(const child of Object.values(v))collect(child,s);};
 for(const[id,v]of Object.entries(r)){const s=new Set<string>();collect(v,s);edges.set(id,s);}
 const done=new Set<string>(),active=new Set<string>();const walk=(id:string)=>{if(done.has(id))return;assert.equal(active.has(id),false,'cycle at '+id);active.add(id);
  for(const dep of edges.get(id)??[])walk(dep);active.delete(id);done.add(id);};
 for(const id of edges.keys())walk(id);assert.equal(done.size,Object.keys(r).length);
});
test('template refuses profile/region/baseline drift and duplicate publication',async()=>{
 const t=await setup();
 assert.throws(()=>patchAdaptiveConfiguredHosts(t.baseline,hash('other'),t.p,image));
 assert.throws(()=>patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),{...t.p,executionEnvironment:'local-simulation'},image));
 assert.throws(()=>patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),t.p,'latest'));
 const active=structuredClone(t.baseline);active.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions=1;
 assert.throws(()=>patchAdaptiveConfiguredHosts(active,hash(active),t.p,image));
 const r=patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),t.p,image).template;
 assert.throws(()=>patchAdaptiveConfiguredHosts(r,hash(r),t.p,image));
});
async function readback(){
 const t=await setup(),r=patchAdaptiveConfiguredHosts(t.baseline,hash(t.baseline),t.p,image),numbers={controller:'17',gateway:'23',watchdog:'9',completion:'42'},snapshots:any={};
 for(const role of adaptiveReleaseHosts){const stem='Adaptive'+role[0].toUpperCase()+role.slice(1),p=r.template.Resources[stem+'Function'].Properties;
  snapshots[role]={concurrency:{ReservedConcurrentExecutions:0},function:{Configuration:{FunctionName:p.FunctionName,Version:numbers[role],
   FunctionArn:`arn:aws:lambda:us-east-1:${account}:function:${p.FunctionName}:${numbers[role]}`,Role:`arn:aws:iam::${account}:role/${p.FunctionName}`,
   State:'Active',LastUpdateStatus:'Successful',PackageType:'Image',Architectures:['x86_64'],MemorySize:512,Timeout:p.Timeout,Environment:p.Environment,
   ImageConfigResponse:{ImageConfig:p.ImageConfig}},Code:{ResolvedImageUri:p.Code.ImageUri}}};
 }
 return{...t,snapshots,numbers};
}
test('observed versions become concrete runtime pins; no guess from version1',async()=>{
 const t=await readback(),r=inspectAdaptiveConfiguredHosts(t.p,image,t.snapshots);
 assert.deepEqual(r.versions,t.numbers);assert.equal(r.profile.gateway.functionVersion,'23');assert.equal(r.profile.controller.functionVersion,'17');
 assert.equal(r.profile.watchdog.functionVersion,'9');assert.match(r.completionFunctionArn,/:42$/);assert.equal(r.launchAuthorized,false);
 const env=adaptiveHostReleaseEnvironment('completion',t.p,image),c=JSON.parse(env.ADAPTIVE_RHO_COMPLETION_PROFILE);
 assert.equal(c.producerImageDigest,image);assert.deepEqual(c.parents,[t.p.parentCampaign]);assert.equal(Object.hasOwn(c,'functionVersion'),false);
 // AWS response map ordering is not part of the Lambda config contract.
 t.snapshots.gateway.function.Configuration.Environment.Variables=Object.fromEntries(Object.entries(t.snapshots.gateway.function.Configuration.Environment.Variables).reverse());
 inspectAdaptiveConfiguredHosts(t.p,image,t.snapshots);
});
test('post-activation watchdog overlay preserves the historical controller profile while verifying exact live identity',async()=>{
 const t=await readback(),overlayImage='sha256:'+'8'.repeat(64),watchdog=t.snapshots.watchdog;
 watchdog.function.Configuration.Version='6';watchdog.function.Configuration.FunctionArn=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-watchdog:6`;
 watchdog.function.Code.ResolvedImageUri=`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${overlayImage}`;
 const result=inspectAdaptiveConfiguredHostsWithWatchdogOverlay(t.p,image,t.snapshots,
  {version:'6',imageDigest:overlayImage,historicalVersion:t.numbers.watchdog});
 assert.equal(result.versions.watchdog,'6');assert.equal(result.profile.watchdog.functionVersion,t.numbers.watchdog);
 assert.deepEqual(result.postActivationWatchdog,{version:'6',imageDigest:overlayImage});
 for(const mutate of [(v:any)=>v.version='7',(v:any)=>v.imageDigest='sha256:'+'7'.repeat(64),(v:any)=>v.historicalVersion='$LATEST',
  (_v:any)=>watchdog.function.Configuration.Role+='-foreign']){
   const overlay={version:'6',imageDigest:overlayImage,historicalVersion:t.numbers.watchdog};mutate(overlay);
   assert.throws(()=>inspectAdaptiveConfiguredHostsWithWatchdogOverlay(t.p,image,t.snapshots,overlay));
 }
});
for(const kind of ['version','image','handler','environment','role','concurrency','timeout','state','missing','extra'])test('readback refuses '+kind,async()=>{
 const t=await readback(),s=t.snapshots.gateway,c=s.function.Configuration;
 if(kind==='version')c.Version='$LATEST';if(kind==='image')s.function.Code.ResolvedImageUri=s.function.Code.ResolvedImageUri.replace(image,hash('OCI-index'));
 if(kind==='handler')c.ImageConfigResponse.ImageConfig.Command=['verify_handler'];if(kind==='environment')c.Environment.Variables.ADAPTIVE_RHO_REGISTRY_PROFILE='{}';
 if(kind==='role')c.Role+='-foreign';if(kind==='concurrency')s.concurrency.ReservedConcurrentExecutions=1;
 if(kind==='timeout')c.Timeout=120;if(kind==='state')c.State='Pending';if(kind==='missing')delete t.snapshots.watchdog;if(kind==='extra')t.snapshots.launch=s;
 assert.throws(()=>inspectAdaptiveConfiguredHosts(t.p,image,t.snapshots));
});
