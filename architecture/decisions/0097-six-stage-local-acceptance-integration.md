# ADR0097: six-stage local semantic acceptance integration

2026-09-14. Step14B local implementation only; no AWS calls or mutations.

## Added integration paths

Selection: verify_selection_chain materializes four versioned stage bundles and
joins accepted generation, training manifest/model and held-out context. Replays
all six versioned policies, verifies the complete twelve-file inventory, policy
file hashes/candidate identities, full inner manifest and lineage receipt. The
selected policies use the existing selector implementation, with independent
normalization/NumPy inference checks; this is not an independent selection method.

Execution: verify_result_chain materializes five stage bundles, binds the result
to a host-selected policy from the accepted selection manifest, verifies both
solver policy-byte hashes, curve/subgroup identities and xG=Q. Environment must
match the host's explicit local/cloud scope. A mandatory trusted execution callback
must verify controller-authored attempt membership and successful stopped-task
observations before returning a verdict. No worker boolean supplies that proof.

Reduction: the same adapter materializes six bundles with execution already
accepted. Reconstructs the final report using that aggregate, accepted model and
held-out context; requires the exact two-file reduction inventory and checks
receipt/settings/report hashes. Cloud provenance remains a host obligation.

Generation: verify_generation_chain materializes the proposed generation bundle,
derives the inner configuration hash from host-authenticated settings and invokes
independent group/increment checks. Uses CandidateGenerationSettings declaration
order and its default generator_version=step06.1, compact JSON without newline.
The fixed profile restricts strings to the known ASCII vocabulary and campaign
grammar, avoiding C# escaping ambiguity. Requires 10 contexts, r8, pool4, mixed
9..11-bit fields, inverse rejection, short_cycle_bound0 and artifacts/generation.
Checks the 33-file inventory, checksum, all resume-marker identities and receipt.
It does not prove the RNG draw history or rejected-candidate statistics.

All paths retain accepted-reference/revision rechecks after computation. Real
durable acceptance still needs the coordinator transaction fence. These adapters
do not create accepted records, callbacks, launches or capacity reservations.

## Evidence and corrections

Full Python command with PYTHONPATH=python:
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`
269 passed in8.04s, exit0. 27 new tests beyond ADR0096: selection10, result10,
generation6, one complete six-stage saved-data acceptance sequence. The sequence
accepts each predecessor before the next validator, reproduces seed29 and x23.
S3/version store and stopped-task provenance are explicitly local doubles. This
does not prove an AWS launch or distributed cloud collision.

Fixtures reuse scientific-H4xjzD generation/evaluation/training data. New selection
fixture copies scientific-355Loc/artifacts/selection and exact stage-settings.json.
Execution fixture copies stage-store-c184c41e9feb4c42853993cf0eed19ec/result.json.
Reduction test uses the current worker report builder over that saved aggregate;
it is a newly constructed local test report, not a fresh experiment result.
No historical files were overwritten and no generator/trainer/Rho process ran.

Generation settings raw hash:
sha256:29e8823d0f2845d3708c5e3f3999060e3348024344cfaf022035581281134cdf.
After C# defaults/ordering, derived inner hash:
sha256:fb4cabd4a1d468951e670b416fc1dc5ef31e5f9a2c31ed08a37b48813ec0602a.
Both match the saved receipt/manifest. An initially suspected old-path mismatch
was disproved by this derivation: no corruption or repair of those artifacts was
needed. Preserve the distinction between raw file hash and parsed-settings hash.

Python3.12 runs via approved
execution; ordinary sandbox reads and scoped Git trust work. Preflight ~63.9GB
free. Historical dirty worktree preserved. No AWS permission blocker encountered.

## Remaining scope

All six stages now have tested local semantic chain adapters. This is NOT the
finished deployment/runtime host: bounded Lambda packaging, pinned request and
response identity, actual trusted accepted-record/attempt lookup, coordinator
invocation and commit integration, cost accounting and separately approved cloud
tests remain. Timing, all report statistics, RNG history and logical counters are
not independently verified merely because their files passed integrity checks.
Step14B remains IN_PROGRESS. No new deployment or scientific run is authorized.
