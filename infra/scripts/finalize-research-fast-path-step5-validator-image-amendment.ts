/** LOCAL ONLY: freeze the minimal ECR amendment discovered before non-IAM writes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),base=join(root,'artifacts/research-fast-path/20261009-simplified-path');
const dir=join(base,'step5-validator-image-amendment-20261011'),proposal=join(base,'step5-runtime-iam-repair-proposal-v2-20261011'),
 iam=join(base,'step5-runtime-iam-repair-execution-20261011');
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');writeFileSync(join(dir,name),bytes,{flag:'wx'});return sha(bytes);};
const preparationBytes=readFileSync(join(dir,'preparation.json')),preparation=JSON.parse(preparationBytes.toString());
const iamBytes=readFileSync(join(iam,'completion.json')),iamCompletion=JSON.parse(iamBytes.toString());
assert.equal(iamCompletion.exactReadback,true);assert.equal(iamCompletion.awsWrites,9);
const image=JSON.parse(execFileSync('docker',['image','inspect',preparation.localTag],{encoding:'utf8',windowsHide:true,maxBuffer:16e6}))[0];
assert.equal(image.Os,'linux');assert.equal(image.Architecture,'amd64');
assert.equal(image.Descriptor.mediaType,'application/vnd.oci.image.manifest.v1+json');
assert.match(image.Id,/^sha256:[a-f0-9]{64}$/);assert.equal(image.Id,image.Descriptor.digest);
const sourcePaths=['infra/scripts/prepare-research-fast-path-step5-validator-image-amendment.ts',
 'infra/scripts/finalize-research-fast-path-step5-validator-image-amendment.ts','infra/lib/scientific-campaign-renewal-v2.ts',
 'infra/lib/scientific-validator-scope-config-v2.ts','infra/lib/scientific-active-campaign-rebind-v2.ts'];
const sourceInventory={schemaVersion:'research-fast-path.source-inventory.1',files:Object.fromEntries(sourcePaths.map(path=>[path,sha(readFileSync(join(root,path)))]))};
const sourceInventoryHash=save('source-inventory.json',sourceInventory);
const preflight={schemaVersion:'research-fast-path.step5-post-iam-preflight.1',capturedAt:new Date().toISOString(),
 iamCompletionSha256:sha(iamBytes),stacks:{ExecutionPlane:'UPDATE_COMPLETE',ControlPlane:'UPDATE_COMPLETE'},
 ecs:{cluster:'adaptive-rho-dev-execution',RUNNING:0,PENDING:0},runningRelevantStepFunctions:0,
 targetRowsPresent:0,octoberReservedMicroUsd:1664880,budgets:[{name:'AdaptiveRhoPlatform-Monthly-20USD',actual:0.303,limit:20,forecast:1.125},
  {name:'adaptive-rho-dev-monthly-5usd',actual:0.192,limit:8}],result:'PASS',awsWrites:0};
const preflightHash=save('post-iam-preflight.redacted.json',preflight);
const approvalId='RESEARCH-FAST-PATH-STEP5-VALIDATOR-IMAGE-AMENDMENT-AND-CONTINUE-20261011';
const manifest={schemaVersion:'research-fast-path.step5-validator-image-amendment-manifest.1',approvalId,
 campaign:preparation.campaign,originalPacketSha256:'sha256:0b9f2e32646bc6fb2194aebe08eaa0973c4e5caea70e3805b907c6bcc97c21be',
 originalManifestSha256:'sha256:b3dc2d6c4650e2cbe4e498de008ad793430411f5bb82e1c791d33d06ad34f3e1',
 iamCompletionSha256:sha(iamBytes),preparationSha256:sha(preparationBytes),preflightSha256:preflightHash,sourceInventorySha256:sourceInventoryHash,
 image:{localTag:preparation.localTag,remoteTag:preparation.remoteTag,digest:image.Id,mediaType:image.Descriptor.mediaType,
  os:image.Os,architecture:image.Architecture,scopeHash:preparation.scopeHash},maximumAdditionalAwsWrites:{ecrPublication:1},executionAuthorized:false};
const manifestHash=save('manifest.json',manifest);
const packet={schemaVersion:'research-fast-path.step5-validator-image-amendment-packet.1',approvalId,campaign:preparation.campaign,
 manifestHash,sourceInventoryHash,preflightHash,amendsPacket:manifest.originalPacketSha256,adoptsCompletedIamRepair:manifest.iamCompletionSha256,
 publication:{repository:'adaptive-rho-dev-workers',tag:preparation.remoteTag,expectedDigest:image.Id,scopeHash:preparation.scopeHash,
  singlePlatform:true,immutable:true,maximumWrites:1},remainingOriginalLimits:{settingsPutObject:8,templatePutObject:6,
  cloudFormationCreateChangeSet:6,cloudFormationExecuteChangeSet:6,routingWrites:1,operatorMutations:4,parentWorkflowStarts:1},
 stopOn:['AccessDenied','digest mismatch','tag collision','drift','active workload','budget mismatch','unreviewed effect','rollback','uncertain AWS call'],executionAuthorized:false};
const packetHash=save('packet.json',packet);
const prompt=`Погоджую \`${approvalId}\` для manifest \`${manifestHash}\`, packet \`${packetHash}\` і source inventory \`${sourceInventoryHash}\`.\n\nПриймаю завершений exact IAM repair \`${manifest.iamCompletionSha256}\` і post-IAM preflight \`${preflightHash}\`. Дозволяю опублікувати рівно один Lambda-сумісний single-platform validator image \`${image.Id}\` у наявний ECR repository \`adaptive-rho-dev-workers\` з immutable tag \`${preparation.remoteTag}\`, виконати exact digest readback, а після PASS продовжити невиконану частину packet \`${manifest.originalPacketSha256}\`: максимум 8 settings/launch-plan PutObject, 6 template PutObject, 6 CreateChangeSet, 6 ExecuteChangeSet, один routing insert, максимум чотири operator mutations і рівно один parent workflow start.\n\nСкасовану попередню campaign не відновлювати й не redrive-ити. Без інших IAM/ECR writes, automatic retries, додаткових кампаній або повторного workflow start. При AccessDenied, digest mismatch, collision, drift, active workload, budget mismatch, unreviewed effect, rollback або uncertain AWS call — зупинитися.`;
writeFileSync(join(dir,'APPROVAL.md'),prompt+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'READY',approvalId,sourceInventoryHash,preflightHash,manifestHash,packetHash,imageDigest:image.Id},null,2));
