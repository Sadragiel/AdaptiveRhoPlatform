# ADR0087: execution collection and Fargate scratch correction

2026-09-13. Local-only implementation and validation; no AWS APIs called.

collectScientificExecutionV2 is a read-only fixed-two-partition collector.
It requires exactly two distinct attached STOPPED reservations and trusted
successful ECS observations. It binds immutable report bytes to claims,
dispatch settings and assigned partitions, checks common scientific input and
runtime identities, bounds total bytes and rejects campaign snapshot drift.
It is NOT mathematical acceptance or generalized adaptive replacement handling.
inspectDispatch now also exposes its verified inputDigest (additive field).
Local chain uses collector before independent Python equations and existing
aggregate acceptance; ECS/S3/image observations remain doubles.

Launcher integration found and corrected two defects BEFORE cloud task start:
1. Execution must use --scientific-execution-v2, not Python --scientific-v2.
2. Read-only root needs a writable /tmp. Earlier local tmpfs checks masked this
   task-definition gap; they did not establish Fargate scratch readiness.

AWS documents default bind volume root/0755 and Dockerfile VOLUME ownership:
https://docs.aws.amazon.com/AmazonECS/latest/developerguide/bind-mount-examples.html
Chosen correction: image-owned /tmp uid/gid65532 mode0700, VOLUME /tmp,
one task-local named scientific-scratch volume mounted read/write at /tmp.
Root filesystem stays read-only; worker remains nonroot. No EFS/EBS, privileged
sidecar, root runtime or IAM expansion. Docker build briefly uses root to set
filesystem metadata, then restores nonroot. Launcher refuses missing/foreign/
host-backed/additional volumes and volumesFrom. Cloud behavior still needs live
verification; local Docker volume parity is not claimed as AWS acceptance.

Both original published images are preserved. New thin images derive from
their exact verified index digests, retaining application bytes/runtime manifests.
Dockerfiles for future full builds also include the fix. Current thin images
do not incorporate unrelated controller-only source additions.

Local images (NOT published):
- scientific-scratch-python-0707f55000844af09b5e1cceca673589
  index sha256:2168c243298986afffec4f8901786822f927f5d6610416e8e78c9ca3014ee856
  linuxamd64 sha256:02cbdddd2c3a0bc466cb8e6a6d364d2475e4ad8969b8a5d50b2352078c36ddfa
  parent sha256:bdfd35eb21664947cc0023968f45741b2df494b9facc283c26ec70fae0595b97
- scientific-scratch-execution-d7728492b6fb454e809e79dc39deb0bc
  index sha256:014038cd79a969e122642483177f02a2ae50eb1f14bb8787ccf4ee8a0acd837d
  linuxamd64 sha256:e881efa7af9bfdb9eb50b11508c999f6c547d7aa68ff0136839bae5aca8e67a1
  parent sha256:e3a6a0a0867ecf0b79cf7d08843f4528f46cf6ad3c31b8126d537e9b87d02115
Build artifacts under artifacts/step14b/<name>, including local-verification.json.

Verification:
- npm run build PASS; npm test454PASS,0failed/skipped/cancelled,41326.1633ms.
  Four collector tests and two launcher tests added; invalid cases include
  missing/duplicate/failed/foreign tasks, incorrect partitions/settings/hashes,
  cancellation/deadline/revision drift, command mismatch and scratch injection.
- build-scientific-scratch-images-local.ps1 PASS: anonymous volume, no tmpfs,
  no network; /tmp writable uid65532 mode0700, /app write refused, application
  bundle/DLL inventory verified, .NET health/Python imports PASS.
- Container C# answer203 independently checked by Python:
  artifacts/step14b/container-execution-e51a6a45c62a4d9cba9958dcaf191adc.
- Container generation10contexts/40candidates and Python validation PASS:
  artifacts/step14b/container-generation-e91dfc51244e47de9197c294712e999e.
- Fresh six-stage RealTraining chain with collector PASS:
  artifacts/step14b/stage-store-c184c41e9feb4c42853993cf0eed19ec.
  Two reports, both C# answers23,6DProws,7attempts/all stopped,6accepted stages.
  All owned temporary containers/anonymous volumes removed by --rm/harness.
  Nested audit values remain old fixtures, not newly measured statistics.
- Accepted warnings: explicit required Docker ARG has no default (builder pins
  it); ONNX readonly telemetry uses memory. Neither grants network or write access.

Next publication requires separate authority for BOTH new tags. Not covered by
earlier exact-image grants. Before push reverify parent/child metadata, stored
proofs and digests; one-shot publication intent per image. No deploy/task launch.
Remaining14B: controller scientific acceptance/callback orchestration, runtime
IaC/permissions, then separately bounded live scientific/failure/scale/cost tests.
