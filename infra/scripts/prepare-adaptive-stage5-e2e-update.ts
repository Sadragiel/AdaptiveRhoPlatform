/** One local-only immutable packet update. The input is the successful
 * container replay receipt, followed by the infrastructure test count. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const root=resolve(__dirname,'../..');
const previous='artifacts/research-fast-path/bundled-sdk-guard-20261127-proposal';
const out='artifacts/research-fast-path/adaptive-stage5-replay-20261127-proposal';
const approvalId='RESEARCH-FAST-PATH-ADAPTIVE-STAGE5-BOUNDED-REPLAY-REPAIR-AND-E2E-20261127';
const target='v2-adaptive-e2e-20261127210000';
const read=(p:string)=>readFileSync(join(root,p));
const json=(p:string)=>JSON.parse(read(p).toString());
const ref=(path:string)=>{const bytes=read(path);return {path,sha256:contentHash(bytes),bytes:bytes.length};};
const put=(name:string,value:unknown)=>{
  const path=`${out}/${name}`;
  writeFileSync(join(root,path),JSON.stringify(value,null,2)+'\n',{flag:'wx',flush:true});
  return ref(path);
};

const [packageDir,qualification,tests,...extra]=process.argv.slice(2);
assert.equal(extra.length,0);
assert.match(packageDir,/^artifacts\/step14b\/adaptive-host-package-[a-f0-9]{32}$/);
assert(qualification.startsWith(packageDir+'/verification-'));
assert.match(qualification.slice(packageDir.length),/^\/verification-[0-9]+\/verification\.json$/);
const infrastructureTests=Number(tests);
assert(Number.isSafeInteger(infrastructureTests)&&infrastructureTests>=2397);
const replay=JSON.parse(readFileSync(0,'utf8'));
assert.equal(replay.status,'PASS_INSTALLED_ADAPTIVE_STAGE5_TO_PAIR');
assert.equal(replay.awsCalls,0);assert.equal(replay.awsWrites,0);
assert.equal(replay.loopbackOnly,true);assert.equal(replay.dynamoDbLocal,true);
assert.equal(replay.actualDotNetWorker,true);assert.equal(replay.actualPythonEquation,true);
assert.equal(replay.completedLocalWorkers,2);assert.equal(replay.controllerStarts,1);assert.equal(replay.callbacks,1);
assert(Number.isSafeInteger(replay.watchdogTicks)&&replay.watchdogTicks>=3);
assert.deepEqual(replay.verifiedStages,['execution','reduction']);
assert.equal(replay.trace.launch.upstreamGet,287);
assert.equal(replay.trace.completion.upstreamGet,287);
assert.equal(replay.trace.launch.conditionalPut,1);
assert.equal(replay.trace.completion.conditionalPut,4);
assert.equal(replay.trace.launch.head??0,0);assert.equal(replay.trace.completion.head??0,0);

const oldManifest=ref(`${previous}/manifest.json`);
assert.equal(oldManifest.sha256,'sha256:2004aaf054f4660f6eb315f5189fd244fc8d2700e91bb28b09ef42cdc4705331');
const oldProposal=ref(`${previous}/proposal.json`);
assert.equal(oldProposal.sha256,json(oldManifest.path).proposalSha256);
const old=json(oldProposal.path), oldPacket=ref(old.packet.path);
assert.equal(oldPacket.sha256,old.packet.sha256);
assert.equal(ref(old.preflight.path).sha256,old.preflight.sha256);
const packet=json(oldPacket.path);
assert.equal(parseResearchFastPathQualifiedPacket(packet).context.campaignId,target);
assert.equal(old.targetCampaign,target);
const host=ref(`${packageDir}/host.cjs`), runtime=ref(`${packageDir}/host-runtime.json`);
const pkg=json(`${packageDir}/package.json`);
const descriptor=json(`${packageDir}/image-build.json`)['containerimage.descriptor'];
assert.equal(host.sha256,pkg.hashes['host.cjs']);assert.equal(host.sha256,replay.hostSha256);
assert.equal(runtime.sha256,pkg.hashes['host-runtime.json']);
assert.equal(descriptor.mediaType,'application/vnd.oci.image.manifest.v1+json');
assert.deepEqual(descriptor.platform,{architecture:'amd64',os:'linux'});
assert.match(descriptor.digest,/^sha256:[a-f0-9]{64}$/);
const hardened=json(qualification);
assert.equal(hardened.status,'PASS_LOCAL_ADAPTIVE_HOST_PACKAGE');assert.equal(hardened.imageId,descriptor.digest);
assert.equal(hardened.packageHash,ref(`${packageDir}/package.json`).sha256);
const fixture='artifacts/step14b/pilot-lineage-runtime-6c678c28dd7b9894/fixture.json';
assert.equal(ref(fixture).sha256,replay.fixtureSha256);
assert.equal(ref(packet.artifacts.validatorImageManifest.path).sha256,packet.artifacts.validatorImageManifest.sha256);
assert.equal(json(packet.artifacts.validatorImageManifest.path).imageDigest,old.images[1].digest);
assert.equal(ref(packet.artifacts.finalizerZip.path).sha256,old.finalizer.sha256);

const localTag='adaptive-rho-adaptive-host:local-'+host.sha256.slice(7,15);
const image={localTag,remoteTag:'step14b-adaptive-host-adaptive-stage5-bounded-replay-20261127',digest:descriptor.digest};
const successor={...packet,adaptive:{...packet.adaptive,platformImageDigest:image.digest,watchdogImageDigest:image.digest,
  hostCodeHash:host.sha256,hostRuntimeManifestHash:runtime.sha256}};
parseResearchFastPathQualifiedPacket(successor);
assert(!existsSync(join(root,out)));
mkdirSync(join(root,out));
const newPacket=put('qualified-packet.json',successor);
const evidence=put('container-replay.json',replay);
const inventory=put('source-inventory.json',{files:[...new Set([
  ...json(old.inventory.path).files.map((entry:{path:string})=>entry.path),
  'infra/lib/adaptive-scientific-finalization.ts','infra/lib/adaptive-scientific-lineage.ts',
  'infra/lib/adaptive-launch-coordinator.ts','infra/lib/adaptive-controller-input.ts','infra/lib/adaptive-versioned-objects.ts',
  'infra/test/adaptive-controller-input.test.ts','infra/test/adaptive-versioned-objects.test.ts',
  'infra/scripts/verify-adaptive-stage5-container.ts','infra/scripts/prepare-adaptive-stage5-e2e-update.ts',
  `${packageDir}/stage5-replay.cjs`,`${packageDir}/package.json`,`${packageDir}/image-build.json`,
  host.path,runtime.path,qualification,fixture,newPacket.path,evidence.path,oldManifest.path,oldProposal.path,
])].sort().map(ref)});
const proposal=put('proposal.json',{
  ...old,approvalId,status:'PROPOSED_NOT_AUTHORIZED',packet:newPacket,inventory,
  supersedes:{manifest:oldManifest,proposal:oldProposal,packet:oldPacket},
  images:[image,old.images[1]],
  qualification:{build:'PASS',infrastructureTests,cdkSynth:'PASS',hardenedHost:ref(qualification),stage5Replay:evidence},
  preflight:{historical:old.preflight,freshRequired:true,awsWrites:0},
  repair:{conditionalCreateScopes:['runtime registry','controller epoch input','execution and reduction outputs'],
    exactVersionReadback:true,uncertainPutReconciliationReadOnly:true,
    upstreamCache:'invocation-local exact key/version; independently recheck mutable accepted references and campaign state'},
  gates:[...old.gates,'require this exact installed-image DispatchExecution-to-verified-pair replay',
    'confirm prior packet produced no cloud mutations; never execute both packets'],
  executionAuthorized:false,requiresExplicitApproval:true,awsWrites:0,
});
const manifest=put('manifest.json',{approvalId,targetCampaign:target,proposalSha256:proposal.sha256,
  qualifiedPacketSha256:newPacket.sha256,sourceInventorySha256:inventory.sha256,
  localReplaySha256:evidence.sha256,repairedImageDigest:image.digest,
  validatorImageDigest:old.images[1].digest,executionAuthorized:false,requiresExplicitApproval:true,awsWrites:0});
writeFileSync(join(root,out,'approval-request.txt'),[
  `Погоджую ${approvalId} для manifest ${manifest.sha256}, proposal ${proposal.sha256}, qualified packet ${newPacket.sha256}, source inventory ${inventory.sha256} і local replay ${evidence.sha256}.`,
  `Дозволяю один technical E2E для ${target} у точних межах нового proposal після fresh read-only preflight і підтвердження actual daily spend ≤ $0.043760. Попередній пакет не виконувати.`,
  `Adaptive-host ${image.digest}, tag ${image.remoteTag}. Validator ${old.images[1].digest}, tag ${old.images[1].remoteTag}. Finalizer ZIP лише exact no-write adoption.`,
  'Приймаю exact-image локальний прохід admission, registry, watchdog, controller start, двох локальних workers, completion, одного callback і перевірки execution/reduction. AWS service transports у replay підмінені локально.',
  'Зберегти наявні межі budget/concurrency, один parent start, durable intent перед кожною mutation та read-only reconciliation для uncertain calls. Без повтору historical campaign, IAM expansion або automatic mutation retries.',
].join('\n\n')+'\n',{flag:'wx',flush:true});
console.log(JSON.stringify({approvalId,manifest,proposal,packet:newPacket,inventory,evidence,image,executionAuthorized:false,awsWrites:0},null,2));
