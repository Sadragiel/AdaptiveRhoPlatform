# ADR0091: independent smoke semantics and truthful cloud reduction

2026-09-14. LOCAL implementation under the approved validator architecture;
no AWS publication/deployment/invocation authorization implied.

Generation validator verifies the fixed 10-context/40-candidate/r8 envelope
from authenticated in-memory file bytes. It independently verifies bounded prime
fields/subgroups, nonsingular curves, point membership, exact curve cardinality,
cofactor, known answer, and 320 alphaG+betaQ increments. Duplicate/inverse steps,
noncanonical/out-of-range numbers, duplicate identities, cross-split identical
mathematical groups, path/count/hash mismatches fail closed. p<=2047 prevents
accidental large-field enumeration. Deadline is checked throughout bounded work.
It does not prove the PRNG sampling distribution or reproduce generator seeds.
Candidate configuration-hash derivation and outer accepted-manifest binding remain
separate integration requirements; do not call this a complete Lambda handler.

Exact spectral validator reconstructs the reduced tag-transition matrix using
independent arithmetic and point encoding. It checks exact spectral gap, leading
eigenvalues, row imbalance, entropy and short-return probabilities, with fixed
1e-8 tolerance, bounded q<=4096/r8, finite numbers and input identity checks.
Generation acceptance is a prerequisite. NumPy eigvals replaces the producer's
SciPy call, but both may share LAPACK: no independent numerical-library claim.
Sampled estimates, adaptive stopping and cheap features are NOT yet validated;
this exact-label check cannot alone authorize evaluation-stage acceptance.

Evidence:19 generation tests and11 exact-label tests PASS. Saved generation
fixture copied byte-preservingly from scientific-H4xjzD/artifacts/generation,
without rerunning generation. The exact label fixture comes from its evaluation
output. Read-only recomputation of all40 saved exact labels passed in0.062s.
Initial fixture transfer exceeded Windows argument length; split fixture patches
fixed it. No failed fixture test is counted as accepted evidence.

Reduction worker previously rejected every AWS result (`aws_executed:false` and
local-only kind). Added explicit cloud-two-process-smoke alongside unchanged
local-two-process-smoke. Both recompute xG=Q with bounded independent arithmetic;
settings kind and result boolean must agree exactly. No local output is converted
to cloud output. billing_usd stays null, no speedup/statistical evidence claim.
The boolean is NOT trusted cloud provenance: coordinator must bind STOPPED ECS
attempts and accepted ancestry before supplying/accepting an aggregate. Published
worker digest still contains old code until separately authorized publication
and reviewed deployment. Frozen campaign/runtime digests were not changed.

Six added reduction tests cover both kinds, type/environment mismatch and forged
solutions. Full command (PYTHONPATH=python):
`.venv/Scripts/python.exe -m pytest python/tests -q --tb=short`.
Result:122 PASS in4.61s, exit0. TypeScript unchanged, earlier465test evidence retained.

Remaining validator work: sampled/adaptive label acceptance, neural artifact and
normalization parity, selection decision checks, full accepted-ancestry/manifest
binding, Lambda host/packaging, coordinator integration and new cost accounting.
Cloud reduction must use new approved image; it cannot run on the frozen old
digest or bypass validation. No experiments or Fargate starts in this change.
