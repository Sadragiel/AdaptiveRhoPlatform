import {parseDispatcherPinsV2,type DispatcherPinsV2} from './scientific-dispatcher-host-v2.js';
import {scientificObservationFoundationV2} from './scientific-observation-policies-v2.js';
import {scientificObserverWorkflowV2} from './scientific-observer-workflow-v2.js';
interface Code {bucket:string;key:string;versionId:string;sha256Base64:string;}
export interface ObservationDeploymentV2 {pins:DispatcherPinsV2;observerCode:Code;dispatcherCode:Code;}
/** Offline initial-creation proposal only. No upload, trigger or parent rewrite.
 * Planned numeric versions MUST be compared with actual published versions
 * before any funding/parent attachment/start. Ref/GetAtt never predicts numbers.
 */
export function scientificObservationResourcesV2(input:ObservationDeploymentV2) {
 const c=structuredClone(input),p=parseDispatcherPinsV2(JSON.stringify(c.pins)),a=p.observer.account;
 const resources:Record<string,any>={...scientificObservationFoundationV2(p)};
 for(const kind of ['observer','dispatcher'] as const){
  const code=kind==='observer'?c.observerCode:c.dispatcherCode;
  const hash=Buffer.from(code.sha256Base64,'base64');
  if(hash.length!==32||hash.toString('base64')!==code.sha256Base64
   ||code.bucket!==`cdk-hnb659fds-assets-${a}-us-east-1`
   ||code.key!==`scientific-v2/${kind}/${hash.toString('hex')}.zip`
   ||typeof code.versionId!=='string'||!code.versionId||code.versionId==='null'
   ||code.versionId.length>1024||/[\x00-\x1f\x7f]/.test(code.versionId))throw Error('invalid immutable observation artifact');
  const title=kind==='observer'?'Observer':'Dispatcher',id=`ScientificV2${title}`;
  const name=`adaptive-rho-dev-scientific-${kind}`,key=`SCIENTIFIC_${kind.toUpperCase()}_PINS`;
  const encoded=JSON.stringify(kind==='observer'?p.observer:p);
  if(Buffer.byteLength(key)+Buffer.byteLength(encoded)>4096)throw Error('observation environment too large');
  resources[id+'Function']={Type:'AWS::Lambda::Function',DependsOn:[id+'Logs'],Properties:{
   FunctionName:name,Runtime:'nodejs22.x',Handler:'index.handler',Architectures:['x86_64'],MemorySize:256,Timeout:30,
   ReservedConcurrentExecutions:1,EphemeralStorage:{Size:512},Role:{'Fn::GetAtt':[id+'Role','Arn']},
   Code:{S3Bucket:code.bucket,S3Key:code.key,S3ObjectVersion:code.versionId},Environment:{Variables:{[key]:encoded}},
   LoggingConfig:{LogGroup:`/aws/lambda/${name}`,LogFormat:'Text'},TracingConfig:{Mode:'PassThrough'}}};
  resources[id+'Version']={Type:'AWS::Lambda::Version',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{
   FunctionName:{Ref:id+'Function'},CodeSha256:code.sha256Base64}};
 }
 resources.ScientificV2ObserverWorkflow={Type:'AWS::StepFunctions::StateMachine',DependsOn:['ScientificV2ObserverVersion'],Properties:{
  StateMachineName:'adaptive-rho-dev-scientific-observer',StateMachineType:'STANDARD',
  RoleArn:{'Fn::GetAtt':['ScientificV2ObserverWorkflowRole','Arn']},
  Definition:scientificObserverWorkflowV2(p.observer.observerPlan.functionArn),
  LoggingConfiguration:{Level:'OFF',IncludeExecutionData:false},TracingConfiguration:{Enabled:false}}};
 resources.ScientificV2ObserverWorkflowVersion={Type:'AWS::StepFunctions::StateMachineVersion',DeletionPolicy:'Retain',UpdateReplacePolicy:'Retain',Properties:{
  StateMachineArn:{Ref:'ScientificV2ObserverWorkflow'},StateMachineRevisionId:{'Fn::GetAtt':['ScientificV2ObserverWorkflow','StateMachineRevisionId']}}};
 return resources;
}
export function addScientificObservationResourcesV2(template:Record<string,any>,input:ObservationDeploymentV2) {
 if(!template.Resources||typeof template.Resources!=='object'||Array.isArray(template.Resources))throw Error('invalid observation baseline');
 const next=structuredClone(template),additions=scientificObservationResourcesV2(input);
 for(const [id,value] of Object.entries(additions)){
  if(Object.hasOwn(next.Resources,id))throw Error('observation resource already exists');next.Resources[id]=value;
 }
 return next;
}
