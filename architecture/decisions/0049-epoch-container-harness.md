# ADR0049: isolated positive epoch container harness

2026-09-12. Test-only adapters; production configuration gates unchanged.

Reuse the real scientific harness with optional fixture/runtime/output paths and
completeEntry mode. The container runs completeEpochWorker, identity bootstrap,
real C# execution and real result publication/reconciliation logic. DynamoDB Local
is real; S3 and task metadata are explicit doubles. Scientific provenance remains
synthetic, not a claim about a deployed image/task. Logical partitions are processed
sequentially; this is not a concurrent multi-container scale measurement.

The wrapper pins the existing local worker image, mounts three copied fixtures and
a bundled test harness read-only, and grants writes only to a new output directory.
Worker and emulator share an isolated network namespace with --network none on
the emulator; only loopback DB access exists. No AWS credentials, ports, daemon
socket, host repository or external network are exposed. Both have bounded
CPU/memory/PIDs and readonly roots. Owned containers are removed; evidence remains.

The harness overrides the image entry point with its mounted Node test runner.
It therefore proves positive orchestration/runtime compatibility inside the image,
NOT successful production --epoch-v1 CLI/service discovery or AWS IAM behavior.
The image's original bundle is not replaced or published.

Bundling test doubles requires --keep-names because they discriminate SDK commands
by constructor name. Initial runs failed before input pinning without this flag.
Only the test bundle setting changed; production guards were not relaxed.

Final run executes three real C# processes: two normal completeEntry successes and
one committed publication with a lost reply. That entry reports failure; read-only
reconciliation recovers the accepted result. Eight attempts per assignment cannot
produce extra processes, and repeated publication cannot overwrite acceptance.
All known-answer results equal203. No capacity release is inferred from results.
