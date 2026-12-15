# ADR0092: sampled/adaptive verification and five-definition image preview

2026-09-14. LOCAL only. No AWS API calls in this work.

scientific_sampled_validator_v2.py independently rebuilds sampled transition
counts using the specified NumPy PCG64 seeds and independent point arithmetic/tag
encoding. It verifies metrics, exact labels, repeat identities, mean/std/CI,
cheap features and fixed four-candidate/top1/two-level adaptive stop policy.
Generation acceptance and authenticated bounded JSON are required first.
No producer spectral evaluator or pipeline is called. NumPy/LAPACK and PRNG
specification are shared dependencies, not independently implemented libraries.

An initial all-row audit rejected four real partial failures. Fixed the validator
to reproduce missing-source-tag failures and match their exact repeat/seed/error;
it cannot hide a failed repeat, invent one, or attach fabricated mean to an empty
estimate. Unknown failure kinds fail closed. Numerical-failure records are not
discarded. Historical producer convention std/CI=0 for one successful repeat is
preserved for parity, NOT a claim of high statistical confidence; adaptive ranking
only treats status=ok as successful. Future scientific protocol may revise this
convention separately, not by rewriting saved evidence.

Read-only audit:all40 labels in10 groups from scientific-H4xjzD passed in0.203s,
including exact, sampled, cheap and adaptive checks. No new generation/training/
scientific experiment. Full Python147PASS in4.81s, exit0:
PYTHONPATH=python .venv/Scripts/python.exe -m pytest python/tests -q --tb=short.
25newtests cover sampled values/seeds, real partial failure, failure tampering,
group trace and feature leakage. Saved fixture bytes retain original provenance.

scientific-python-image-update-v2.ts is a PURE template transformer for exactly
five Python task definitions. Replaces only their image with published platform
digest bc18c6443d03f410e09de682934b1484be75e82f452747f33297363d255235a3.
Reverting these five fields must reproduce the entire original JSON. Rejects
missing/foreign/already-updated/multicontainer definitions, transforms and wrong
account. No IAM, log, execution-task or other field/resource change; no AWS calls.
BuildPASS and3targeted testsPASS. Synthetic templates are not a live change set.

Actual change-set preparation needs separate authority: fresh deployed template
and idle-state reads, upload proposal to existing CDK bucket, create/review update
change set for AdaptiveRhoPlatform-dev-ExecutionPlane only. Do not execute it or
start tasks. Reject changes outside five taskdefs. Never modify the frozen old
campaign to pretend it already uses new image; future campaign runtime binding
and price/launch approval remain separate.

Remaining: whole-stage manifest/accepted-ancestry joins, neural normalization/
model parity, selection/reduction acceptance, Lambda host/packaging and coordinator
integration. The new sampled validator is NOT in the previously published worker
image; it belongs to the separately approved validator architecture. No need to
republish the worker merely to distribute validator code. 14B not complete.
