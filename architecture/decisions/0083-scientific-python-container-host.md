# ADR0083: token-free Python stage host and local container

2026-09-13. Local only; image publication/deployment not authorized yet.

ScientificInputS3V2 reads exact pinned settings and ancestor manifests, plus
content-addressed objects under those same campaign/configuration ancestors.
It requires explicit non-null versions, dispatch-account bucket, us-east-1 and
one SDK attempt; caps streams, checks sizes/version/hash, closes streams and
propagates cancellation. Materializer still verifies accepted completion and
per-file version/manifest provenance. Reader scope is not completion authority.

bootstrapScientificWorkerV2 now tolerates coordinator attachment latency:
read-only wait up to30observations with1second gaps inside existing deadline.
Foreign ARN, stopped/cancelled/missing attempt or store error fails closed.
No task attach, launch retry, worker claim or computation precedes attachment.

ScientificPythonHostV2 obtains hash-only workerBody from the durable store,
rejects raw-token envelopes, checks launch token/dispatch/config/image/revision,
then composes input reads, own-stage publication and existing monitored Python
handlers. Dedicated scientific-python-main-v2 validates image manifest and
assignment environment, uses S3/DynamoDB only and fails unassigned. Supports
generation/evaluation/training/selection/reduction; execution is explicitly
rejected, not silently replaced by Python. DP host remains a separate gap.

Local image reuses Step12 dependency image matched by recorded ID, pinned Node
and .NET images, current generator/Python/schema bytes and bundled host. Actual
build inventory and bundle/DLL hashes record dirty/untracked source; git HEAD
is explicitly a baseline, not a claim those bytes were committed. Runs as65532,
tested read-only with no network,1CPU/2GiB. Initial raw-ID FROM attempt was
interpreted as registry name; unique local tag of verified ID fixed build.
First real generator test found missing ICU despite successful runtime/import
checks. Copied ICU from pinned .NET base without changing algorithm/culture.

Accepted local image build:
artifacts/step14b/scientific-python-7eaaa531daaa4926a4db0632841108cb
index ID sha256:bdfd35eb21664947cc0023968f45741b2df494b9facc283c26ec70fae0595b97;
linux/amd64,825904675bytes. Registry image digest must be independently checked
after publication; index/config/child manifest IDs are not interchangeable.
Real container generator test PASS:
artifacts/step14b/container-generation-b1b63d0f695d4fdb8fef23b8bab450bc;
10contexts,40candidates, independent Python hard validation PASS.
No production measurements, training-in-container or AWS end-to-end claim.

Checks: build PASS; full infra434PASS,0fail/skips/cancelled,46532.0661ms before
final host/main additions; final targeted reader/host/wait suite6PASS.
DynamoDB-local restart harness PASS at
artifacts/step14b/stage-store-b6e3b42a297249b6af9928f361c13a88, reusing existing
audited scientific fixture, not new solver measurements. Harness-owned containers
removed; build images/failed build artifacts retained for diagnosis.
ONNX telemetry persisted-ID warning accepted under read-only/no-network test;
Docker required-base-ARG warning accepted because build script always supplies
verified unique local base. Neither warning weakens scientific checks.

Remaining: image registry publication and task-definition/IAM review, queue
coordinator, execution cloud DP bridge, full container stage chain and separately
approved bounded live failure/scale/cost verification. No AWS calls in this work.
