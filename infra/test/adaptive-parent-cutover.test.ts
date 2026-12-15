import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchAdaptiveParentCutover,type AdaptiveParentCutover} from '../lib/adaptive-parent-cutover.js';
import {upstreamFixture} from './fixtures/scientific-upstream.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),a='000000000000',base=`arn:aws:lambda:us-east-1:${a}:function:`,
 dir=resolve(__dirname,'../../artifacts/step14b/adaptive-host-dependency-review-aba400c4-172f-4153-bcdd-e43c2ae8cfe0');
function fixture(){const b=JSON.parse(readFileSync(resolve(dir,'ControlPlane-template.json'),'utf8').replaceAll('<ACCOUNT_ID>',a)),campaign='v2-adaptive-local',configurationHash=hash('LOCAL');
 const arn=base+'adaptive-rho-dev-scientific-dispatcher:37',i:AdaptiveParentCutover={parentCampaign:campaign,configurationHash,
  dispatcherFunction:{Configuration:{FunctionName:'adaptive-rho-dev-scientific-dispatcher',FunctionArn:arn,Version:'37',State:'Active',LastUpdateStatus:'Successful',
   Environment:{Variables:{SCIENTIFIC_DISPATCHER_PINS:JSON.stringify({dispatcherArn:arn,observer:{campaignId:campaign}}),
    SCIENTIFIC_LAUNCH_PINS:JSON.stringify({campaignId:campaign,configurationHash})}}}},
  launchArn:base+'adaptive-rho-dev-adaptive-launch:17',completionGateArn:base+'adaptive-rho-dev-adaptive-completion:42',executionTimeoutSeconds:1800};
 return{b,i};}
function decode(d:any){return JSON.parse(d['Fn::Join'][1].map((p:any)=>typeof p==='string'?p:'GATE_INTRINSIC').join(''));}
test('saved 97-resource parent template migrates exactly two resources, four upstream stages and cancellation retained',()=>{
 const{b,i}=fixture(),saved=JSON.stringify(b),r=patchAdaptiveParentCutover(b,hash(b),i),out=r.template.Resources;
 assert.equal(JSON.stringify(b),saved);assert.equal(Object.keys(out).length,97);assert.equal(r.deployable,false);assert.equal(r.launchAuthorized,false);
 for(const id of Object.keys(b.Resources))if(!r.modified.includes(id))assert.deepEqual(out[id],b.Resources[id],id);
 const before=decode(b.Resources.ScientificV2Workflow80641A01.Properties.DefinitionString),after=decode(out.ScientificV2Workflow80641A01.Properties.DefinitionString);
 for(const key of ['Begin','Cancel','Rejected','Failed','CancellationUnconfirmed','VerifyGeneration','VerifyEvaluation','VerifyTraining','VerifySelection'])assert.deepEqual(after.States[key],before.States[key]);
 for(const stage of ['Generation','Evaluation','Training','Selection'])assert.deepEqual(after.States['Dispatch'+stage],{...before.States['Dispatch'+stage],
  Parameters:{...before.States['Dispatch'+stage].Parameters,FunctionName:i.dispatcherFunction.Configuration.FunctionArn}});
 assert.equal(after.States.DispatchExecution.Parameters.FunctionName,i.launchArn);assert.equal(after.States.VerifyAdaptivePair.Parameters.FunctionName,i.completionGateArn);
 assert(!after.States.DispatchReduction&&!after.States.VerifyReduction&&!after.States.VerifyExecution);assert.equal(after.States.InstallAdaptivePair.Next,'Succeeded');
 const old=b.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement,next=out.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement;
 assert.equal(old.length,next.length);for(let n=0;n<old.length-1;n++)assert.deepEqual(next[n],old[n]);
 assert.deepEqual(next.at(-1).Resource,[i.dispatcherFunction.Configuration.FunctionArn,i.launchArn,i.completionGateArn]);
 const top=(v:any)=>Object.fromEntries(Object.entries(v).filter(([k])=>k!=='Resources'));assert.deepEqual(top(b),top(r.template));
 assert.throws(()=>patchAdaptiveParentCutover(r.template,hash(r.template),i));
});
for(const kind of ['baseline','campaign','configuration','unqualified','version','failedHost','foreignLaunch','unbounded','retry','timeout','gate','policy','logging','extra'])test('parent migration rejects '+kind,()=>{
 const {b,i}=fixture();let pin=hash(b);const d=i.dispatcherFunction.Configuration,w=b.Resources.ScientificV2Workflow80641A01;
 if(kind==='baseline')pin=hash('other');if(kind==='campaign')i.parentCampaign='v2-other';if(kind==='configuration')i.configurationHash=hash('other');
 if(kind==='unqualified')d.FunctionArn=d.FunctionArn.replace(/:[0-9]+$/,'');if(kind==='version')d.Version='38';if(kind==='failedHost')d.LastUpdateStatus='Failed';
 if(kind==='foreignLaunch')i.launchArn=i.launchArn.replace(a,'111111111111');if(kind==='unbounded')i.executionTimeoutSeconds=3601;
 if(kind==='retry'){w.Properties.DefinitionString['Fn::Join'][1][0]=w.Properties.DefinitionString['Fn::Join'][1][0].replace('"Begin":{','"Begin":{"Retry":[{"ErrorEquals":["States.ALL"]}],');}
 if(kind==='timeout')w.Properties.DefinitionString['Fn::Join'][1]=w.Properties.DefinitionString['Fn::Join'][1].map((p:any)=>typeof p==='string'?p.replace('"TimeoutSeconds":7200','"TimeoutSeconds":7199'):p);
 if(kind==='gate')w.Properties.DefinitionString['Fn::Join'][1][1]={'Fn::GetAtt':['Foreign','Arn']};
 if(kind==='policy')b.Resources.ScientificV2RoleDefaultPolicy9858D04E.Properties.PolicyDocument.Statement.at(-1).Resource='*';
 if(kind==='logging')w.Properties.LoggingConfiguration.IncludeExecutionData=true;if(kind==='extra')(i as any).allowRun=true;
 if(['retry','timeout','gate','policy','logging'].includes(kind))pin=hash(b);
 assert.throws(()=>patchAdaptiveParentCutover(b,pin,i));
});
test('registered upstream parent cutover requires exact sealed binding and actual dispatcher version',()=>{
 const t=fixture(),f=upstreamFixture('dispatcher');t.i.parentCampaign=f.profile.campaignId;t.i.configurationHash=f.profile.configurationHash;
 t.i.dispatcherFunction.Configuration={...t.i.dispatcherFunction.Configuration,FunctionArn:f.context.invokedFunctionArn,Version:f.context.functionVersion,
  Environment:{Variables:{SCIENTIFIC_UPSTREAM_PROFILE:f.profileRaw,SCIENTIFIC_UPSTREAM_PROFILE_HASH:f.profileHash}}};
 assert.throws(()=>patchAdaptiveParentCutover(t.b,hash(t.b),t.i));t.i.upstreamRegistryRow=f.row;
 assert.equal(patchAdaptiveParentCutover(t.b,hash(t.b),t.i).legacyExecutionAndReductionReachable,false);
 for(const change of [(x:any)=>x.upstreamRegistryRow.digest=hash('wrong'),(x:any)=>x.parentCampaign='v2-other',
  (x:any)=>x.dispatcherFunction.Configuration.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE_HASH=hash('wrong')]){
  const bad=structuredClone(t.i);change(bad);assert.throws(()=>patchAdaptiveParentCutover(t.b,hash(t.b),bad));}
});
