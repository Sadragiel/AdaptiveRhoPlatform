# ADR0128: trusted inbox observer and bounded dynamic-owner loop

2026-09-16. Local Option A implementation; NOT cloud publication/deploy/run authority.

The worker neither supplies controller commands nor declares its output accepted.
The trusted observer reads the gateway's immutable bootstrap/cursor and selected
sample with strong reads, checks bytes/hash/dispatch/task/fence/frozen sampling
bounds, and preserves the original generation time. Cursor advancement after its
read cannot change an immutable selected sample. The actual C# session CAS rejects
concurrent revision/epoch changes; there is no second TypeScript scaling heuristic.

One bounded observer pass coalesces the latest report per active owner (<=2).
It waits for a fresh complete cohort rather than resetting the delta baseline on
every poll. A new final report or genuinely stale known reporter can produce an
explicitly incomplete round. Rising trusted cost at the safety threshold also
permits an incomplete round. Slightly future reports wait for clock alignment;
the inbox already bounds future skew to2s. Never replace report time with arrival
time. Warming-up owners remain subject to task/campaign watchdog deadlines.

Every applied observation has a closed-schema receipt binding source sample and
bootstrap hashes, before/after session hashes, one trusted timestamp and exact
command. Its request ID is derived from command bytes. An uncertain commit permits
ONE read-only reconciliation against the durable command ID, no second apply.
AccessDenied/Unauthorized propagates immediately, without a success read-back.
Terminal-event headroom is preserved before accepting more observation rounds.

The trusted collector discovers at most ONE object under the exact attempt result
prefix (ListObjectsV2 MaxKeys2), rejects ambiguity/pagination, pins HEAD VersionId
and retrieves that exact version with owner/size/content-hash verification. It
reconstructs the assignment from the durable bootstrap and final report; the
runtime-inventory hash is a trusted approved-image input, not a worker claim.
Existing independent bounded Python arithmetic and C# receipt/CAS remain required.
No write, delete, overwrite or broad enumeration is added by discovery.

`admitAdaptiveOwners` fills only the CURRENT actual C# target, with <=2 new starts
per pass. It chooses available stable logical partitions, reserves before sending,
and calls the existing dispatch-intent/ECS lifecycle. A lost reservation reply is
not a new dispatch opportunity. An unattached reservation without dispatch intent
requires attention; there is deliberately no automatic re-dispatch/refund path.

`adaptiveCampaignTick` composes reconciliation -> stopped-result collection ->
observation -> epoch closure/activation -> bounded admission. Pending changes wait
for all old owners to be observed STOPPED and their outcomes resolved. Closures
explicitly distinguish completed logical work from aborted epochs. New activation
requires enough remaining starts, cumulative reserve AND command history for
reserve/attach/stop/accept of the next logical work set plus final closure. A later
pass resumes from an already persisted close; it does not replay uncertain writes.
The host returns bounded/unresolved/invalid-evidence states rather than inventing
success or starting retries. The independent watchdog remains the safety backstop.

This module creates no SDK clients/timers, funding writer, scheduler or deployed
handler. The eventual host must bind invocation authority, frozen inputs/cost
source and total polling/runtime budget. Code composition alone is not permission
to call RunTask. Workers cannot call the trusted observer/collector ports.

Evidence deliberately separates two claims:

1. Actual C# mathematical workers + DynamoDB Local + durable observer + independently
   reconstructed collector: two verified203G=Q results at TRAIN p421/q227.
2. Actual C# decision/CAS + DynamoDB Local + synthetic telemetry/time/ECS/funding:
   slowdown800->80steps/s requests1->2, then automatic close/activate/two admissions;
   cold observer restart and lost committed ACK preserve state, all three synthetic
   failed attempts remain in history, no fabricated scientific success.

Neither proves real AWS authentication, cloud scaling, optimal concurrency,
held-out scientific improvement or a pilot result. Existing fixed-two route,
historical evidence and financial reservations are unchanged.

Next: actual controller/gateway/verifier packaging and trusted host bindings,
independent watchdog + all-six-stage composition, opt-in IaC/IAM and full cost
envelope; then ONE grouped AWS proposal and separate fresh finance/run approval.
