/** Pure acyclic phases. Each consumes a reviewed CURRENT baseline and real
 * receipts/readback from earlier phases. No SDK, version arithmetic, active IAM
 * edits, registration or launch. All altered functions remain concurrency0. */
import assert from 'node:assert/strict';import {contentHash} from './cloud-worker-contract.js';
import {finalizerCompanionDefinitionV2} from './scientific-finalizer-companion-v2.js';
import {scientificObserverWorkflowV2} from './scientific-observer-workflow-v2.js';
import {scientificLaunchWorkflowV2} from './scientific-launch-workflow-v2.js';
import {parseScientificUpstreamProfileV2,scientificUpstreamKinds,type ScientificUpstreamProfileV2} from './scientific-upstream-registry-v2.js';
const hash=(v:unknown)=>contentHash(Buffer.from(JSON.stringify(v))),retain={DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain'},
 title=(s:string)=>s[0].toUpperCase()+s.slice(1),ref=(s:string)=>({Ref:s});
function base(b:any,pin:string){assert.equal(hash(b),pin);assert(b.Resources);return structuredClone(b);}
function report(b:any,n:any,phase:string){
 const added=Object.keys(n.Resources).filter(k=>!Object.hasOwn(b.Resources,k)),modified=Object.keys(b.Resources).filter(k=>hash(b.Resources[k])!==hash(n.Resources[k]));
 assert(Object.keys(b.Resources).every(k=>Object.hasOwn(n.Resources,k)));for(const k of Object.keys(b))if(k!=='Resources')assert.deepEqual(n[k],b[k]);
 for(const k of added)assert.equal(n.Resources[k].Type,'AWS::Lambda::Version');
 return{phase,template:n,added,modified,removed:[],activationAuthorized:false,deployable:false,launchAuthorized:false};
}
function version(r:any,kind:string,suffix:string,codeHash?:string){
 const fn='ScientificV2'+kind+'Function',id='ScientificV2Adaptive'+kind+'Version'+suffix;
 assert(/^[a-f0-9]{16}$/.test(suffix));assert(!r[id],'phase already composed');
 r[id]={Type:'AWS::Lambda::Version',...retain,Properties:{FunctionName:ref(fn),...(codeHash?{CodeSha256:codeHash}:{}),Description:'Adaptive upstream; disabled pending scoped cutover and immutable registry'}};return id;
}
function functionProperties(r:any,kind:string){const p=r['ScientificV2'+kind+'Function']?.Properties;
 assert.equal(r['ScientificV2'+kind+'Function']?.Type,'AWS::Lambda::Function');assert.equal(p.FunctionName,'adaptive-rho-dev-scientific-'+kind.toLowerCase());
 assert([0,1].includes(p.ReservedConcurrentExecutions));return p;}
function qualified(arn:string,account:string,name:string,service='lambda'){
 assert(new RegExp(`^arn:aws:${service}:us-east-1:${account}:${service==='lambda'?'function':'stateMachine'}:adaptive-rho-dev-scientific-${name}:[1-9][0-9]{0,8}$`).test(arn)&&!/[\r\n]/.test(arn));
}
export interface UpstreamScopeTargetV2 {account:string;campaignId:string;configurationHash:string;scopeHash:string;validatorImageDigest:string}
function target(i:UpstreamScopeTargetV2){assert.deepEqual(Object.keys(i).sort(),['account','campaignId','configurationHash','scopeHash','validatorImageDigest']);
 assert(/^[0-9]{12}$/.test(i.account)&&i.account.length===12);assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(i.campaignId)&&!/[\r\n]/.test(i.campaignId));
 for(const h of [i.configurationHash,i.scopeHash,i.validatorImageDigest])assert(/^sha256:[a-f0-9]{64}$/.test(h)&&h.length===71);}
export function patchUpstreamValidatorV2(b:any,pin:string,i:UpstreamScopeTargetV2){
 target(i);const n=base(b,pin),p=functionProperties(n.Resources,'Validator');assert.equal(p.PackageType,'Image');
 assert.notEqual(p.Environment.Variables.VALIDATOR_SCOPE_HASH,i.scopeHash,'already scoped or wrong source');
 assert.notEqual(p.Environment.Variables.VALIDATOR_CODE_HASH,i.validatorImageDigest,'new baked scope requires new verified image');
 assert.equal(p.Environment.Variables.VALIDATOR_BUCKET_OWNER,i.account);
 p.Code={ImageUri:`${i.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${i.validatorImageDigest}`};
 p.Environment.Variables.VALIDATOR_SCOPE_HASH=i.scopeHash;p.Environment.Variables.VALIDATOR_CODE_HASH=i.validatorImageDigest;p.ReservedConcurrentExecutions=0;
 const id=version(n.Resources,'Validator',hash(i).slice(7,23));return{...report(b,n,'validator'),versionLogicalId:id};
}
export function inspectUpstreamFunctionV2(template:any,kind:string,actual:any,concurrency:any){
 assert(['Validator','Finalizer',...scientificUpstreamKinds.map(title)].includes(kind));const p=functionProperties(template.Resources,kind),c=actual.Configuration;
 assert.equal(p.ReservedConcurrentExecutions,0);assert.equal(concurrency.ReservedConcurrentExecutions,0);assert(c&&typeof c.Version==='string');
 const account=p.PackageType==='Image'?p.Environment.Variables.VALIDATOR_BUCKET_OWNER:p.Code.S3Bucket.match(/^cdk-hnb659fds-assets-([0-9]{12})-us-east-1$/)?.[1];assert(account);
 qualified(c.FunctionArn,account,kind.toLowerCase());assert.equal(c.FunctionArn.split(':').at(-1),c.Version);assert.equal(c.FunctionName,p.FunctionName);
 assert.equal(c.State,'Active');assert.equal(c.LastUpdateStatus,'Successful');assert.deepEqual(c.Environment?.Variables,p.Environment.Variables);assert(!c.Environment?.Error);
 assert.equal(c.MemorySize,p.MemorySize);assert.equal(c.Timeout,p.Timeout);assert.deepEqual(c.Architectures,p.Architectures);
 assert.deepEqual(c.EphemeralStorage,p.EphemeralStorage);assert.deepEqual(c.LoggingConfig,p.LoggingConfig);
 assert.equal(c.Role,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${kind.toLowerCase()}`);
 if(p.PackageType==='Image'){assert.equal(c.PackageType,'Image');assert.equal(actual.Code.ResolvedImageUri,p.Code.ImageUri);}
 else {assert.equal(c.Runtime,p.Runtime);assert.equal(c.Handler,p.Handler);const m=/\/([a-f0-9]{64})\.zip$/.exec(p.Code.S3Key);assert(m);assert.equal(c.CodeSha256,Buffer.from(m[1],'hex').toString('base64'));}
 return {functionArn:c.FunctionArn,version:c.Version,launchAuthorized:false};
}
export function patchUpstreamFinalizerV2(b:any,pin:string,i:UpstreamScopeTargetV2,validator:any,concurrency:any){
 target(i);const v=inspectUpstreamFunctionV2(b,'Validator',validator,concurrency),n=base(b,pin),p=functionProperties(n.Resources,'Finalizer');
 assert.equal(b.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_SCOPE_HASH,i.scopeHash);
 assert.equal(b.Resources.ScientificV2ValidatorFunction.Properties.Environment.Variables.VALIDATOR_CODE_HASH,i.validatorImageDigest);
 const old=JSON.parse(p.Environment.Variables.SCIENTIFIC_FINALIZER_PINS);assert.notEqual(old.campaignId,i.campaignId);assert.equal(old.configurationHash,i.configurationHash);
 p.Environment={Variables:{SCIENTIFIC_FINALIZER_PINS:JSON.stringify({campaignId:i.campaignId,configurationHash:i.configurationHash,pin:{functionArn:v.functionArn,codeHash:i.validatorImageDigest},scopeHash:i.scopeHash})}};
 p.ReservedConcurrentExecutions=0;const m=/\/([a-f0-9]{64})\.zip$/.exec(p.Code.S3Key);assert(m);
 const id=version(n.Resources,'Finalizer',hash(p.Environment).slice(7,23),Buffer.from(m[1],'hex').toString('base64'));return{...report(b,n,'finalizer'),versionLogicalId:id};
}
/** Existing immutable workflow version resource will be replaced WITH Retain;
 * report explicitly, do not hide this behind an unchanged template expression. */
export function scientificWorkflowVersionDescriptionV2(name:string,definition:any){
 assert(['ScientificV2FinalizerCompanion','ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow'].includes(name));
 return `AdaptiveRhoPlatform ${name} ${hash(definition)}`;
}
function workflow(r:any,name:string,definition:any,dependsOn:string[]){const v=r[name+'Version'],w=r[name];
 assert.equal(w.Type,'AWS::StepFunctions::StateMachine');assert.equal(w.Properties.StateMachineType,'STANDARD');
 assert.equal(w.Properties.LoggingConfiguration.Level,'OFF');assert.equal(w.Properties.LoggingConfiguration.IncludeExecutionData,false);
 assert.equal(v.Type,'AWS::StepFunctions::StateMachineVersion');assert.equal(v.DeletionPolicy,'Retain');assert.equal(v.UpdateReplacePolicy,'Retain');
 assert.deepEqual(v.Properties,{StateMachineArn:ref(name),StateMachineRevisionId:{'Fn::GetAtt':[name,'StateMachineRevisionId']}});
 assert.notDeepEqual(w.Properties.Definition,definition,'workflow already bound');w.Properties.Definition=definition;w.DependsOn=dependsOn;
 // The future value of StateMachineRevisionId is not always shown by
 // DescribeChangeSet. This content-addressed static property guarantees that
 // the retained immutable version is explicitly replaced with the new revision.
 v.Properties.Description=scientificWorkflowVersionDescriptionV2(name,definition);
}
export function patchUpstreamCompanionV2(b:any,pin:string,i:UpstreamScopeTargetV2,finalizer:any,concurrency:any,finalizerVersionId:string){
 target(i);const f=inspectUpstreamFunctionV2(b,'Finalizer',finalizer,concurrency),n=base(b,pin),r=n.Resources;
 const config=JSON.parse(r.ScientificV2FinalizerFunction.Properties.Environment.Variables.SCIENTIFIC_FINALIZER_PINS);
 assert.equal(config.campaignId,i.campaignId);assert.equal(config.configurationHash,i.configurationHash);assert.equal(config.scopeHash,i.scopeHash);
 assert.equal(r[finalizerVersionId]?.Type,'AWS::Lambda::Version');assert.deepEqual(r[finalizerVersionId].Properties.FunctionName,ref('ScientificV2FinalizerFunction'));
 workflow(r,'ScientificV2FinalizerCompanion',finalizerCompanionDefinitionV2({campaignId:i.campaignId,configurationHash:i.configurationHash,functionArn:f.functionArn}),[finalizerVersionId]);
 return{...report(b,n,'companion'),retainedVersionReplacements:['ScientificV2FinalizerCompanionVersion']};
}
export function inspectUpstreamWorkflowV2(template:any,id:string,physicalVersionArn:string,actual:any,account:string){
 const names:Record<string,string>={ScientificV2FinalizerCompanion:'finalizer-companion',ScientificV2ObserverWorkflow:'observer',ScientificV2LaunchWorkflow:'launch'};assert(names[id]);
 qualified(physicalVersionArn,account,names[id],'states');assert.equal(actual.stateMachineArn,physicalVersionArn);assert.equal(actual.type,'STANDARD');assert.equal(actual.status,'ACTIVE');
 // Live SDK readback carries Definition as JSON text, while durable evidence
 // intentionally normalizes it to an object. Accept only those two equivalent
 // representations so a cold resume does not stringify an object as
 // "[object Object]" before the same semantic comparison.
 const definition=typeof actual.definition==='string'?JSON.parse(actual.definition):structuredClone(actual.definition);
 assert(definition&&typeof definition==='object'&&!Array.isArray(definition),'invalid workflow definition');
 assert.deepEqual(definition,template.Resources[id].Properties.Definition);assert.deepEqual(actual.loggingConfiguration,{level:'OFF',includeExecutionData:false});
 assert.deepEqual(actual.tracingConfiguration,{enabled:false});assert.equal(actual.roleArn,`arn:aws:iam::${account}:role/adaptive-rho-dev-scientific-${id==='ScientificV2FinalizerCompanion'?'finalizer-companion':names[id]+'-workflow'}`);
 return{workflowVersionArn:physicalVersionArn,launchAuthorized:false};
}
export interface UpstreamZipReceiptV2 {bucket:string;key:string;versionId:string;sha256Base64:string}
export function patchRegisteredUpstreamHostsV2(b:any,pin:string,p:ScientificUpstreamProfileV2,codes:Record<'controller'|'observer'|'dispatcher',UpstreamZipReceiptV2>){
 const raw=JSON.stringify(p),profile=parseScientificUpstreamProfileV2(raw,hash(p)),n=base(b,pin),versionIds:Record<string,string>={};
 assert.deepEqual(Object.keys(codes).sort(),[...scientificUpstreamKinds].sort());
 for(const kind of scientificUpstreamKinds){const c=codes[kind],codeHash=Buffer.from(c.sha256Base64,'base64'),prefix=kind==='dispatcher'?'launching-dispatcher':kind;
  assert.equal(codeHash.length,32);assert.equal(codeHash.toString('base64'),c.sha256Base64);assert.equal(c.bucket,`cdk-hnb659fds-assets-${profile.account}-us-east-1`);
  assert.equal(c.key,`scientific-v2/${prefix}/${codeHash.toString('hex')}.zip`);assert(c.versionId&&!['null','PENDING','UNPUBLISHED'].includes(c.versionId)&&c.versionId.length<=1024&&!/[\x00-\x1f\x7f]/.test(c.versionId));
  const properties=functionProperties(n.Resources,title(kind));assert.equal(properties.Runtime,'nodejs22.x');assert.equal(properties.Timeout,30);
  assert(!properties.Environment.Variables.SCIENTIFIC_UPSTREAM_PROFILE,'registered host already installed');
  properties.Code={S3Bucket:c.bucket,S3Key:c.key,S3ObjectVersion:c.versionId};properties.Environment={Variables:{SCIENTIFIC_UPSTREAM_PROFILE:raw,SCIENTIFIC_UPSTREAM_PROFILE_HASH:hash(p)}};
  properties.ReservedConcurrentExecutions=0;versionIds[kind]=version(n.Resources,title(kind),hash({profile,c}).slice(7,23),c.sha256Base64);
 }
 return{...report(b,n,'registered-upstream-hosts'),versionIds};
}
export function patchRegisteredUpstreamWorkflowsV2(b:any,pin:string,observations:Record<'controller'|'observer'|'dispatcher',{function:any;concurrency:any}>,versionIds:Record<string,string>){
 const n=base(b,pin),seen:Record<string,string>={};let profileRaw:string|undefined;
 for(const kind of scientificUpstreamKinds){const o=observations[kind],f=inspectUpstreamFunctionV2(b,title(kind),o.function,o.concurrency);
  seen[kind]=f.functionArn;assert.equal(b.Resources[versionIds[kind]]?.Type,'AWS::Lambda::Version');assert.deepEqual(b.Resources[versionIds[kind]].Properties.FunctionName,ref('ScientificV2'+title(kind)+'Function'));
  const vars=b.Resources['ScientificV2'+title(kind)+'Function'].Properties.Environment.Variables;parseScientificUpstreamProfileV2(vars.SCIENTIFIC_UPSTREAM_PROFILE,vars.SCIENTIFIC_UPSTREAM_PROFILE_HASH);
  if(profileRaw)assert.equal(vars.SCIENTIFIC_UPSTREAM_PROFILE,profileRaw);else profileRaw=vars.SCIENTIFIC_UPSTREAM_PROFILE;
 }
 workflow(n.Resources,'ScientificV2ObserverWorkflow',scientificObserverWorkflowV2(seen.observer),[versionIds.observer]);
 workflow(n.Resources,'ScientificV2LaunchWorkflow',scientificLaunchWorkflowV2(seen.controller),[versionIds.controller]);
 return{...report(b,n,'upstream-workflows'),retainedVersionReplacements:['ScientificV2ObserverWorkflowVersion','ScientificV2LaunchWorkflowVersion']};
}
