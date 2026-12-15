/** Local-only next-stage projection from observed registered-host versions. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {planActiveRemainingScientificWorkflowsV2} from '../lib/scientific-active-campaign-rebind-v2.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..');
const source=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const old=join(source,'step4-active-registered-hosts-proposal-v3-20261010');
const previous=join(source,'step4-six-stage-execution-20261010/active-registered-hosts-rollback-recovery');
const out=join(source,'step4-active-remaining-workflows-proposal-v3-20261010');
const sha=(value:Buffer|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const hash=(value:unknown)=>sha(JSON.stringify(value));
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const unredact=(value:string)=>value.replaceAll('<ACCOUNT_ID>',account);
const read=(path:string)=>JSON.parse(unredact(readFileSync(path,'utf8')));
const completeBytes=readFileSync(join(previous,'completion.json'));
const completionSha256='sha256:fe992dbbb398d59eb441a3e480117b1dbae17a1536687e188d2d9eaec0f6c23f';
assert.equal(sha(completeBytes),completionSha256);
const completion=read(join(previous,'completion.json'));
assert.equal(completion.stackStatus,'UPDATE_COMPLETE');
const priorPacketBytes=readFileSync(join(old,'packet.json'));
const priorPacketSha256='sha256:12321fc79c24b47f6d88d0f2829e78432d33bade6aabcafea84ebd111c52e5ec';
assert.equal(sha(priorPacketBytes),priorPacketSha256);
const priorPacket=read(join(old,'packet.json'));
const before=read(join(old,'projected-template.redacted.json'));
assert.equal(hash(before),completion.templateHash);
assert.equal(completion.templateHash,priorPacket.afterTemplateSha256);
const oldArn=(kind:'observer'|'controller')=>{
  const id=kind==='observer'?'ScientificV2ObserverWorkflow':'ScientificV2LaunchWorkflow';
  const definition=JSON.stringify(before.Resources[id].Properties.Definition);
  const pattern=new RegExp(`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-${kind}:[1-9][0-9]*`,'g');
  const matches=[...new Set(definition.match(pattern)??[])];
  assert.equal(matches.length,1,`${kind} historical workflow identity ambiguous`);
  return matches[0];
};
const oldArns={observer:oldArn('observer'),controller:oldArn('controller')};
const newArns={observer:completion.qualifiedVersions.observer,
  controller:completion.qualifiedVersions.controller};
for(const kind of ['observer','controller'] as const)assert.notEqual(oldArns[kind],newArns[kind]);
const logicalIds={observer:priorPacket.addedVersionLogicalIds.observer,
  controller:priorPacket.addedVersionLogicalIds.controller};
const projection=planActiveRemainingScientificWorkflowsV2(before,completion.templateHash,
  'v2-adaptive-acceptance-20260917',priorPacket.campaign,oldArns,newArns,logicalIds);
assert.deepEqual(projection.modifiedWorkflowLogicalIds,
  ['ScientificV2ObserverWorkflow','ScientificV2LaunchWorkflow']);
assert.deepEqual(projection.retainedVersionReplacementLogicalIds,
  ['ScientificV2ObserverWorkflowVersion','ScientificV2LaunchWorkflowVersion']);
const sourceFiles=['infra/lib/scientific-active-campaign-rebind-v2.ts',
  'infra/lib/scientific-active-rebind-review-v2.ts',
  'infra/lib/scientific-upstream-release-review.ts',
  'infra/scripts/prepare-research-fast-path-remaining-workflows.ts',
  'infra/scripts/run-research-fast-path-remaining-workflows-stage.ts',
  'infra/test/scientific-active-rebind-review-v2.test.ts'];
const inventory={schemaVersion:'research-fast-path.source-inventory.1',
  files:Object.fromEntries(sourceFiles.map(path=>[path,sha(readFileSync(join(root,path)))]))};
const inventoryBytes=JSON.stringify(inventory,null,2)+'\n';
const packet={schemaVersion:'research-fast-path.active-remaining-workflows-packet.1',
  approvalId:'RESEARCH-FAST-PATH-ACTIVE-REMAINING-WORKFLOWS-20261010',
  status:'PROPOSED_NOT_AUTHORIZED',phase:'active-remaining-workflows',
  stack:'AdaptiveRhoPlatform-dev-ExecutionPlane',region:'us-east-1',
  campaign:priorPacket.campaign,sourceInventorySha256:sha(inventoryBytes),
  registeredHostsCompletionSha256:completionSha256,
  beforeTemplateSha256:completion.templateHash,
  afterTemplateSha256:projection.afterTemplateHash,
  otherStackTemplateSha256:priorPacket.otherStackTemplateSha256,
  oldArns,newArns,newVersionLogicalIds:logicalIds,
  changeSetName:`research-fast-path-remaining-workflows-${projection.afterTemplateHash.slice(7,23)}`,
  modifiedWorkflowLogicalIds:projection.modifiedWorkflowLogicalIds,
  retainedVersionReplacementLogicalIds:projection.retainedVersionReplacementLogicalIds,
  maxAdditionalWrites:{conditionalTemplatePutObject:1,CreateChangeSet:1,
    ExecuteChangeSet:1,allOtherWrites:0},
  gates:['fresh read-only stack/workload/budget and qualified-host preflight',
    'conditional immutable template publication and one CreateChangeSet',
    'strict both-view review before one ExecuteChangeSet',
    'stable UPDATE_COMPLETE and exact qualified observer/launch workflow readback'],
  prohibited:['IAM changes','routing mutation','funding','campaign registration',
    'Fargate or workflow start','manual Lambda invocation','change-set deletion','automatic retry'],
  stopOn:['AccessDenied','drift','active workload','review mismatch','rollback','uncertain AWS call'],
  executionAuthorized:false};
const packetBytes=JSON.stringify(packet,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
const manifest={schemaVersion:'research-fast-path.active-remaining-workflows-manifest.1',
  approvalId:packet.approvalId,packetSha256:sha(packetBytes),
  sourceInventorySha256:sha(inventoryBytes),registeredHostsCompletionSha256:completionSha256,
  remainingAwsWrites:3,executed:false};
const manifestBytes=JSON.stringify(manifest,null,2)+'\n';
const projectedBytes=JSON.stringify(projection.template,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n';
mkdirSync(out);
for(const [name,bytes] of [['source-inventory.json',inventoryBytes],['packet.json',packetBytes],
  ['manifest.json',manifestBytes],['projected-template.redacted.json',projectedBytes]] as const)
  writeFileSync(join(out,name),bytes,{flag:'wx'});
console.log(JSON.stringify({directory:out,approvalId:packet.approvalId,
  sourceInventorySha256:sha(inventoryBytes),manifestSha256:sha(manifestBytes),
  packetSha256:sha(packetBytes),before:completion.templateHash,after:projection.afterTemplateHash,
  awsCalls:0,awsWrites:0}));
