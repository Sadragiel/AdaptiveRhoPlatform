# ADR0096: bounded evaluation-stage chain acceptance

2026-09-14. Local Step14B continuation after Windows sandbox recovery.

`scientific_evaluation_chain_v2.verify_evaluation_chain` composes versioned
generation/proposed-evaluation manifest reads with numerical spectral validation.
The host must supply the exact accepted generation reference, approved image
digests, frozen settings hash and live campaign-revision check. Inputs are not
accepted merely because a worker labels them complete. Commit fencing remains
the coordinator's responsibility.

Settings are checked before any reads: fixed paths, tag/mapping, sample sizes
64/128, two repeats, exact subgroup bound4096, top1, finite seed/tolerances and
exact raw settings hash. Canonical configuration hash is derived from those
host-authenticated bytes, not taken from the proposed manifest. Existing
manifest-reader budgets and namespace/version/hash checks apply unchanged.

The fixed package includes 25 files: ten label files, ten resume markers and
five top-level files. For each accepted generation context, inner source hashes
are checked and existing independent exact/sampled/adaptive group validation is
run on all four candidates. Full manifest fields, source/label/summary hashes,
resume-marker configuration/candidate bindings and lineage dataset metadata are
reconstructed and compared. Accepted records/revision are rechecked after the
mathematics. No worker execution, training or output regeneration is performed.

Source fixture is the existing saved scientific-H4xjzD generation/evaluation
archive from ADR0095. Exact evaluation settings come from saved
scientific-0D4Ah2/stage-settings.json. Test S3 manifests/client and accepted-state
lookup are synthetic wrappers, not live AWS evidence.

First full test exposed an incomplete new inventory definition which omitted
the producer's ten resume markers. Corrected the validator to include and verify
those markers; existing producer artifacts and worker code were not changed.
11 new tests cover the saved complete bundle, wrong spectral gaps, receipts,
manifests, summary integrity, label order, extra files, resume candidate binding,
wrong settings/hash and revision changes after validation.

Verification (PYTHONPATH=python):
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`
242 passed in6.93s, exit0. Python3.12.10 via explicitly approved execution;
ordinary sandbox file reads/patches and per-command scoped Git trust work.
Existing historical dirty worktree untouched; ~63.9GB free at preflight.

Limits: group numerical tolerances and shared RNG conventions remain those
documented in ADR0092. Summary-report numerical assertions and runtime timing
are NOT independently verified here; returned flags explicitly remain false.
Generation acceptance itself must have been established by the trusted host.
This completes a local evaluation-chain integration path, not a deployed Lambda
or full Step14B. No AWS calls, image changes, IAM changes, Fargate/workflow starts
or dissertation experiment launches occurred.

Next: generation/selection/execution/reduction host composition, bounded Lambda
packaging and request-response binding, actual trusted accepted-record lookup,
coordinator wiring, then separately approved cloud validation. Preserve frozen
campaigns and previously published images; do not mark Step14B complete locally.
