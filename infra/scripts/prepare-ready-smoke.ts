import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { contentHash } from '../lib/cloud-worker-contract.js';
import { parseScientificBundle } from '../lib/scientific-worker.js';
import { parseReadyTestSpec, readyTestSpecHash } from '../lib/ready-interruption-hook.js';
import { estimateEnvelope } from '../lib/execution-envelope.js';
import { readySpecHash } from './support/ready-interruption-guard.js';
// Offline immutable proposal only. Never rebuilds or rewrites the published image.
async function main() {
  assert.equal(process.argv.length,2);
  const root=resolve(__dirname,'../..'), build=join(root,'artifacts/step14b/ready-image-562fe61842b14391bf8c00ec088d11fb');
  const prior=JSON.parse(await readFile(join(root,'artifacts/step14b/interrupt-packet-20260911/packet.json'),'utf8'));
  const runtime=JSON.parse(await readFile(join(build,'runtime.json'),'utf8'));
  const spec=parseReadyTestSpec(runtime.interruption_test),input=await readFile(join(build,'scientific-input.json'));
  assert.equal(readyTestSpecHash(spec),readySpecHash);assert.equal(contentHash(input),spec.inputSha256);
  assert.equal(spec.work.experimentId,'step14b-interrupt-ready-20260911');
  assert.equal(contentHash(await readFile(join(build,'worker/AdaptiveRho.Worker.dll'))),runtime.worker_dll_sha256);
  parseScientificBundle(input,spec.work,spec.codeRevision);
  const envelope={...prior.envelope,imageDigest:'sha256:67909c689d9a0b8e0329c51ea9495602925bb1da94aa27bd1dc0c1b5f8d02e0f'};
  const estimate=estimateEnvelope(envelope,prior.rates,Math.floor(Date.now()/1000));
  assert.equal(estimate.reservedMicroUsd,122680);
  const packet={...prior,schema_version:'14B.ready.1',work:spec.work,input_sha256:contentHash(input),input_bytes:input.length,
    baseline_code_revision:spec.codeRevision,worker_dll_sha256:runtime.worker_dll_sha256,envelope,estimate,
    expected_task_revision:6,ready_spec:spec,ready_spec_sha256:readySpecHash,
    deployment_evidence:'docs/verification/STEP14B_READY_IMAGE_DEPLOYED.md',
    pricing_note:'Unexpired prior snapshot; refresh prices and account-wide financial gates before live approval.'};
  const output=join(root,'artifacts/step14b/ready-packet-20260911');
  await mkdir(output); // Fail on reuse, including partially written output.
  await writeFile(join(output,'scientific-input.json'),input,{flag:'wx'});
  await writeFile(join(output,'packet.json'),JSON.stringify(packet,null,2),{flag:'wx'});
  console.log(JSON.stringify({output,envelopeHash:estimate.envelopeHash,reservedMicroUsd:estimate.reservedMicroUsd,aws_calls:false}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
