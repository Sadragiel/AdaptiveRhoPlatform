# ADR0086: dedicated scientific execution host and image

2026-09-13. Local source/build/runtime checks PASS. No AWS calls this turn.

runScientificExecutionHostV2 binds campaign/configuration, launch intent,
dispatch hash/deadline, image/revision and approved DP assembly boundary.
It refuses callback capabilities and uses the existing bootstrap to discover
actual ECS identity, wait for attachment, claim once and monitor computation
through immutable S3 publication/readback and per-attempt result handoff.
No aggregate manifest, acceptance, callback, capacity release or RunTask.
S3 inputs remain pinned to ancestor/settings versions. No latest fallback.

New execution envelope is strict schema2: exact keys, attempt/task identity,
campaign/config hashes, partition0|1 of2, all lineage hashes and canonical
base64 result. It checks structural provenance, NOT mathematical correctness.
Coordinator must still match dispatch/settings, selected policy and all
partition identities, independently verify equations, then accept aggregate.
Local chain now uses the same encoder/decoder on real C# outputs.

Dedicated scientific-execution-main-v2 validates runtime manifest/DLL inventory
and bounded assignment before constructing clients. It handles SIGTERM, uses
region us-east-1/maxAttempts1, exposes only generic failure logs. It is separate
from legacy and Python entrypoints. No deployed task definition references it.

Verification:
- npm run build PASS; npm test448PASS,0failed/skipped/cancelled,36633.071ms.
- New4tests cover strict envelopes, host ordering, identity/token/deadline
  refusals, corrupt readback and no retry after uncertain handoff.
- Build script build-scientific-execution-image-local.ps1 PASS. First attempts
  failed on missing Docker base reference then ESM/CJS helper import. Resolved
  via public pulls of the SAME pinned digests and correcting the helper import.
  Failed artifact directories retained. No root-user/AWS use for recovery.
- Successful artifacts/step14b/scientific-execution-272977cb9af04880ada8943121c352ca.
  Index sha256:e3a6a0a0867ecf0b79cf7d08843f4528f46cf6ad3c31b8126d537e9b87d02115.
  Linuxamd64 manifest sha256:8d8bab37ccc4ff5ab5deaa6b7f64fb755df02824119f4bd1abfdfdc325380f2c.
  Config sha256:7eb060f8b32d883b285f1e1e1ea0908cb2881d745d8f4fecd725641b4569d28e.
  Docker inspect293562487bytes,linux/amd64,user65532:65532.
  Bundle sha256:13d05447bb45406b0b5dbae67952ffe6ede81565f60cd5c1a8cd9523425d4cc5.
  Assembly1772faa21027e9fa22ca830a0cca20be6f6a91994875f911352700ff89fca21a.
  Inventory hashes actual working-tree bytes; HEAD is baseline only.
- verify-scientific-execution-container-local.ps1 -BuildName
  scientific-execution-272977cb9af04880ada8943121c352ca PASS.
  artifacts/step14b/container-execution-01a3d4a976bb40cc8d33d4f2d2c38ff5:
  no-network/nonroot image inventory parity, real C# known-answer203, independent
  Python equation PASS. In-memory DP smoke, NOT shared/cloud scientific run.
- Fresh real six-stage chain via verify-step14b-stage-store-local.ps1
  -ScientificRunId9ea1efc6749545e39dbbc35fb87837e1 -RealTraining PASS:
  artifacts/step14b/stage-store-e42bd48d1fbb4c239d7b2d913c4be8d4.
  Two reports decoded after STOPPED, both C# answers23,6DProws scope parity,
  independent equation PASS,6stages accepted,7attempts/all stopped. Emulator
  removed. S3/ECS/images remain doubles. Nested audit timings are old fixtures.

Next cloud gate: separately approve ECR publication of exact new execution
image, not covered by earlier Python publication. No AWS access denial observed
this turn (AWS not called). Before publication rerun STS/ECR readonly preflight,
inventory/image checks, require fresh immutable tag, one-shot durable intent,
protected docker login and exact remote index/platform digest verification.
Do NOT reuse the old hardcoded Python publisher. No IAM/deploy/run implied.
Coordinator composition and runtime task-role/task-definition integration plus
live failure/scaling/cost evidence remain before14B completion.
