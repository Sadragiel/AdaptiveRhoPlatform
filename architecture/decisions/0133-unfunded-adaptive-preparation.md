# ADR0133: one offline, unfunded adaptive preparation

Date: 2026-09-16. Status: accepted for LOCAL implementation only.
Extends ADR0132; no cloud approval is implied.

## Decision

Prepare the source, actual C# initial state, admission intent, controller/gateway/
watchdog scopes, finite controller workflow and finalization scope together.
Every artifact is byte/hash inventoried. A single function uses the real pinned
C# create AND inspect processes; there is no second TypeScript session algorithm.

The independent admission-intent hash commits the parent ID/config/revision/digest,
lineage/source/initial state/create request and entire preparation specification.
All derived scopes use this hash. The intent does not contain derived scope hashes,
so no self-referential/circular hash construction exists. The future funded grant
row may reference this immutable intent; the intent itself always remains unfunded.

Preparation has no DynamoDB row keys, grant writer, session persistence, funding
or launch path. Both manifest and intent explicitly say funded=false,
launchAuthorized=false and requiresFreshFinancialApproval=true. A preparer caller
cannot turn these flags on. Future grant admission is a separate authorized
transaction checking current account/campaign budgets, the accepted parent digest
and this complete inventory. Simply uploading these files is not admission.

Reuse existing closed controller/gateway/watchdog scope validators. Derive all
regional ARNs from one runtime account. Reject unqualified versions, wrong gateway,
incompatible source revision, reused parent ID, insufficient starts for logical
partitions, or contradictory C# bounds. The initial C# plan permits only the
accepted walk hash and uses the short derived source ID. Later selection of a
different candidate requires separately validated source binding.

Keep all supplied existing watchdog campaigns, reject duplicates or >4 combined;
the caller must obtain a complete live inventory during future deployment review.
This offline function cannot assert that the caller supplied the full account list.

Require the maximum telemetry sample cap to cover task lifetime plus initial/final
samples. Require the worst-case scheduler invocation/wait budget to fit the workflow
timeout, and that timeout plus task/stop-grace feasibility fit the remaining campaign
window. Recheck the parent lineage after actual C# validation and reject time/source
changes. Pricing values/hash are inputs, not price discovery or financial approval;
the full reviewed cost envelope remains a separate deployment/live-launch gate.

## Evidence and limitations

20new TypeScript tests use the actual pinned C# process, including deterministic
repeat, altered state, unknown fields/bounds, source race, limits, timing, telemetry,
version and retained-watchdog cases. Closed manifest shape plus8Python tests.
Actual local artifact proof and independent verification:
`artifacts/step14b/adaptive-preparation-local-1789567101788/`.
Cloud IDs, cost and parent metadata are explicitly synthetic. No AWS operation.

Detailed report: `docs/verification/STEP14B_ADAPTIVE_SCIENTIFIC_LINEAGE.md`.
Still missing: atomic funded grant admission, parent execution-stage acceptance and
idempotent workflow callback/host integration, opt-in IaC/single-watchdog migration,
full cost review, rebuilt bound package and separately approved live acceptance.
