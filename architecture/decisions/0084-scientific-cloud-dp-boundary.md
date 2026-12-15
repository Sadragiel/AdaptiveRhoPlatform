# ADR0084: scientific cloud DP access boundary

2026-09-13. Local implementation/tests PASS. User approved the campaign/code
DP isolation design with "так". This is NOT permission to change AWS IAM,
deploy resources, publish images or launch tasks. Obtain separate exact grants.

Existing C# storage key is experiment|context|curve|subgroup|walk-hash|
dp-shared-14A.1|revision|assembly-hash. Keep it unchanged for compatibility.
Campaign ID is bound immutably to campaign configuration by the v2 admission
ledger. The walk hash is separate from that campaign configuration hash.
TypeScript now derives the same key and DLL inventory hash; it rejects delimiter,
wildcard/newline injection and mismatched mathematical identities. The new
cloud execution adapter checks host campaign/revision/image and all DLL bytes
before calling the existing AWS DP route. Existing local adapter still rejects
AWS. No CLI/task definition points at this new adapter yet.

Proposed worker IAM allows only DynamoDB GetItem/PutItem on existing dev DP
table in us-east-1. LeadingKeys must start with exact campaign plus delimiter,
and end with exact protocol/revision/assembly hash. Middle wildcard accommodates
context/curve/subgroup/walk hash chosen dynamically by preceding stages. No
Scan/Query/Delete/Update/BatchWrite, other campaign prefix or other code suffix.
This authorizes all mathematical contexts for that campaign/code, not just one
selected context. It is not an exact-key restriction or per-partition isolation.
The two partitions intentionally share this namespace to find collisions.

Why approval matters: this is a new worker data-write permission and a deliberate
campaign-level boundary. More restrictive exact keys would require preparing
them after selection (potential pause/role update between workflow stages), or
a dedicated mediated DP service. Do not silently grant workers IAM mutation
rights to solve dynamic configuration. A compromised worker could access other
valid contexts within its own allowed campaign/code namespace; independent
equation/provenance validation remains necessary before accepting results.

Verification: build PASS; full infra439PASS,0failed/skipped/cancelled,
48601.3092ms. Fresh local six-stage run via RealTraining passed generation,
evaluation, training, selection, two actual C# DP processes and reduction.
Both processes recovered23; Python independently checked subgroup equation.
Emulator-only Scan of6actual C# rows verified scope parity. Scan is NOT part of
cloud IAM. Evidence artifacts/step14b/stage-store-5a55ca7ec84a4ed49ee14e49f475a365;
seven attempts/all stopped; owned Docker emulator removed by harness.
Audit object includes older fixture statistics: fresh evidence is explicitly
actualStage/freshExecution/freshReduction/realCSharpDpScopeParity entries, not
the inherited audit wall times. No AWS scale/failure/cost claim.

Remaining: execution worker result handoff/aggregation,
coordinator and image/task-role deployment integration, then separately approved
bounded live tests. Merely exporting a cloud adapter does not make14B complete.
