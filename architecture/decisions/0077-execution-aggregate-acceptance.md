# ADR 0077: scientific-v2 execution aggregate acceptance

Date: 2026-09-13. Local implementation; no deployment authority.

Single-worker completion remains forbidden for execution. A controller may call
`acceptExecutionAggregate` only with a trusted semantic validator and a versioned
stage artifact. The store derives ALL execution attempts from the campaign ledger;
the caller cannot supply a subset. Every attempt must be attached, STOPPED and
claimed against the same stage input. Receipt members contain attempt, taskArn,
inputDigest and claimDigest in reservation order. `execution-attempts.json` is the
exact compact JSON encoding of schema_version, stage, experiment_id,
configuration_hash and members, in that order.

Acceptance checks all ancestor references, file versions/hashes, the receipt and
scientific validator. One transaction fences every member claim/input, the
campaign revision/digest, admission identity and ancestors, then inserts the stage
result once. A concurrent reservation/cancellation/release changes the campaign
revision and prevents stale acceptance. No ledger reset or accounting refund.

An unclaimed or unattached attempt cannot be silently excluded. This conservative
version needs explicit reconciliation for such failures; it does not yet prove
the complete cloud failure-recovery acceptance criterion. Completion inspection
remains compatible with existing stage-result records. No historical records are
migrated or rewritten.

The local bridge uses existing C# shared-DP workers and keeps campaign config hash
separate from selected walk config hash in partition lineage. Only loopback
DynamoDB endpoints are accepted until v2 collision IAM and cloud routing are
reviewed. A fresh local result is not cloud, adaptive-scale or cost evidence.
