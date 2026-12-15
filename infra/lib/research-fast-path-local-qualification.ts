import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';
import {parseResearchFastPathCampaignContext,type ResearchFastPathCampaignContext} from './research-fast-path-campaign-context.js';
import {scientificStagesV2} from './scientific-work-contract-v2.js';

const campaignPattern=/\bv2-adaptive-(?:e2e|acceptance)-[A-Za-z0-9._-]+\b/g;
const adaptivePattern=/\badaptive-(?:e2e|acceptance)-[A-Za-z0-9._-]+\b/g;
const evidenceKeys=new Set(['historicalEvidence','sourceReceipt']);

export interface QualificationArtifact {name:string;kind:'json'|'text';value:unknown}
export interface QualificationFinding {artifact:string;path:string;value:string;reason:string}

function visit(value:unknown,path:string[],artifact:string,target:ResearchFastPathCampaignContext,findings:QualificationFinding[],evidence=false){
  const permittedEvidence=evidence||path.some(x=>evidenceKeys.has(x));
  if(typeof value==='string'){
    const identities=[...(value.match(campaignPattern)??[]),...(value.match(adaptivePattern)??[])];
    for(const identity of identities)if(!permittedEvidence&&identity!==target.campaignId&&identity!==target.adaptiveCampaignId)
      findings.push({artifact,path:path.join('.'),value:identity,reason:'foreign campaign identity in executable material'});
    return;
  }
  if(Array.isArray(value)){value.forEach((item,index)=>visit(item,[...path,String(index)],artifact,target,findings,permittedEvidence));return;}
  if(value&&typeof value==='object')for(const [key,item] of Object.entries(value))visit(item,[...path,key],artifact,target,findings,permittedEvidence);
}

/** Scan exact materialized artifacts, not source fixtures. Historical identities
 * are allowed only under two closed evidence-only field names. */
export function inspectForeignCampaignIdentities(context:unknown,artifacts:QualificationArtifact[]){
  const target=parseResearchFastPathCampaignContext(context),findings:QualificationFinding[]=[];
  assert.equal(new Set(artifacts.map(x=>x.name)).size,artifacts.length,'duplicate artifact name');
  for(const artifact of artifacts){
    assert(artifact.name&&!/[\r\n]/.test(artifact.name));
    const value=artifact.kind==='json'?structuredClone(artifact.value):String(artifact.value);
    visit(value,[],artifact.name,target,findings);
  }
  return{status:findings.length?'FAIL' as const:'PASS' as const,findings,artifactCount:artifacts.length,
    inventorySha256:contentHash(Buffer.from(JSON.stringify(artifacts)))};
}

function strings(value:unknown,out:string[]=[]){
  if(typeof value==='string')out.push(value);
  else if(Array.isArray(value))value.forEach(x=>strings(x,out));
  else if(value&&typeof value==='object')Object.values(value).forEach(x=>strings(x,out));
  return out;
}
function isPureReadStatement(statement:any){
  const actions=(Array.isArray(statement?.Action)?statement.Action:[statement?.Action]).filter((x:unknown)=>typeof x==='string') as string[];
  return actions.length>0&&actions.every(action=>/^(?:[^:]+:)?(?:Get|List|Describe|BatchGet)/.test(action));
}
function managedPolicyScanView(document:any){
  assert(Array.isArray(document?.Statement),'managed policy statement list');
  return{executable:{...document,Statement:document.Statement.filter((row:any)=>!isPureReadStatement(row))},
    sourceReceipt:{readOnlyHistoricalScopes:document.Statement.filter(isPureReadStatement)}};
}

const stableTechnicalReadKeys=[
  'SCIENTIFIC_CAMPAIGN#v2-adaptive-e2e-*','ADMISSION#v2-adaptive-e2e-*',
  'SCIENTIFIC_VALIDATOR_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_OBSERVER_GRANT#v2-adaptive-e2e-*',
  'SCIENTIFIC_LAUNCH_GRANT#v2-adaptive-e2e-*','SCIENTIFIC_UPSTREAM_RUNTIME#v2-adaptive-e2e-*',
];
function hasExactStableTechnicalCampaignRead(document:unknown,account:string){
  const statements=(document as any)?.Statement; if(!Array.isArray(statements))return false;
  const matches=statements.filter((s:any)=>JSON.stringify(s).includes('v2-adaptive-e2e-*'));
  if(matches.length!==1)return false;
  const s=matches[0],condition=s?.Condition;
  return s.Sid==='ReadOnlyNewRenewalCampaignAndAdmission'&&s.Effect==='Allow'&&s.Action==='dynamodb:GetItem'&&
    s.Resource===`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`&&
    condition?.StringEquals?.['aws:RequestedRegion']==='us-east-1'&&condition?.Null?.['dynamodb:LeadingKeys']==='false'&&
    JSON.stringify(condition?.['ForAllValues:StringLike']?.['dynamodb:LeadingKeys'])===JSON.stringify(stableTechnicalReadKeys);
}

/** Cross-artifact campaign/configuration gate. It intentionally requires each
 * runtime IAM document to carry both bindings; a stage cannot silently retain
 * a prior campaign while the launch plan is renewed. */
export function qualifyCampaignBindings(input:{
  context:unknown;
  launchPlan:any;
  validatorScope:any;
  validatorImageManifest:any;
  routingProfile:any;
  routingBinding:any;
  workflowInput:any;
  iamDocuments:Record<string,unknown>;
}){
  const c=parseResearchFastPathCampaignContext(input.context);
  assert.equal(input.launchPlan.campaignId,c.campaignId);assert.equal(input.launchPlan.configurationHash,c.configurationHash);
  assert.equal(input.validatorScope.campaign,c.campaignId);assert.equal(input.validatorScope.configuration_hash,c.configurationHash);
  assert.equal(input.validatorImageManifest.campaign,c.campaignId);assert.equal(input.validatorImageManifest.configurationHash,c.configurationHash);
  assert.equal(input.validatorImageManifest.scopeHash,c.scopeHash);assert.equal(input.validatorImageManifest.scopeSha256,c.scopeHash);
  assert.equal(input.validatorImageManifest.imageDigest,c.runtime.validatorImage.digest);
  assert.equal(input.routingProfile.campaignId,c.campaignId);assert.equal(input.routingProfile.configurationHash,c.configurationHash);
  assert.equal(input.routingBinding.launch.campaignId,c.campaignId);assert.equal(input.routingBinding.launch.configurationHash,c.configurationHash);
  assert.equal(input.workflowInput.experiment_id,c.campaignId);assert.equal(input.workflowInput.configuration_hash,c.configurationHash);
  const expectedIam=[
    'operator','renewalReadOnly','renewalPublication','adaptiveBaselineReadOnly','validator','finalizer','companion',
    'dispatcher','observer','observerWorkflow','launchWorkflow','controllerA','controllerB',
    ...scientificStagesV2.map(stage=>`worker-${stage}`),
  ];
  assert.deepEqual(Object.keys(input.iamDocuments).sort(),expectedIam.sort(),'global IAM document inventory');
  const campaignBound=new Set(['operator','renewalPublication','adaptiveBaselineReadOnly','validator','finalizer','companion','dispatcher','observer',
    ...scientificStagesV2.map(stage=>`worker-${stage}`)]);
  const configurationBound=new Set(['validator','finalizer','observer',
    ...scientificStagesV2.map(stage=>`worker-${stage}`)]);
  for(const [name,document] of Object.entries(input.iamDocuments)){
    const values=strings(document),text=JSON.stringify(document);
    const stableTechnicalRead=name==='renewalReadOnly'&&hasExactStableTechnicalCampaignRead(document,c.account);
    if(campaignBound.has(name)||name==='renewalReadOnly')assert(text.includes(c.campaignId)||stableTechnicalRead,`${name} missing campaign binding`);
    if(configurationBound.has(name))
      assert(text.includes(c.configurationHash.slice(7)),`${name} missing configuration binding`);
    const hasTechnicalCampaignWildcard=values.some(x=>x.includes('v2-adaptive-e2e-*'));
    if(hasTechnicalCampaignWildcard)assert(stableTechnicalRead,
      `${name} has wildcard technical campaign resource outside exact stable GetItem diagnostic access`);
  }
  const controllerText=JSON.stringify([input.iamDocuments.controllerA,input.iamDocuments.controllerB]);
  assert(controllerText.includes(c.campaignId),'controller policies missing campaign binding');
  assert(controllerText.includes(c.configurationHash.slice(7)),'controller policies missing configuration binding');
  assert(JSON.stringify(input.iamDocuments.observerWorkflow).includes(c.runtime.lambdaVersions.observer),'observer workflow role missing exact observer version');
  assert(JSON.stringify(input.iamDocuments.launchWorkflow).includes(c.runtime.lambdaVersions.controller),'launch workflow role missing exact controller version');
  const artifacts:QualificationArtifact[]=[
    {name:'context',kind:'json',value:c},{name:'launch-plan',kind:'json',value:input.launchPlan},
    {name:'validator-scope',kind:'json',value:input.validatorScope},{name:'validator-image',kind:'json',value:input.validatorImageManifest},
    {name:'routing-profile',kind:'json',value:input.routingProfile},{name:'routing-binding',kind:'json',value:input.routingBinding},
    {name:'workflow-input',kind:'json',value:input.workflowInput},
    ...Object.entries(input.iamDocuments).map(([name,value])=>({name:`iam/${name}`,kind:'json' as const,
      value:['operator','renewalReadOnly','renewalPublication','adaptiveBaselineReadOnly'].includes(name)?managedPolicyScanView(value):value})),
  ];
  const foreign=inspectForeignCampaignIdentities(c,artifacts);assert.equal(foreign.status,'PASS',JSON.stringify(foreign.findings));
  return{status:'PASS' as const,campaignId:c.campaignId,configurationHash:c.configurationHash,scopeHash:c.scopeHash,
    iamDocuments:Object.keys(input.iamDocuments).length,artifactCount:foreign.artifactCount,inventorySha256:foreign.inventorySha256};
}
