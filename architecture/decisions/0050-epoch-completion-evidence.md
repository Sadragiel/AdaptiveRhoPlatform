# ADR0050: read-only epoch result-set completion evidence

2026-09-12. Local implementation; no workflow callback or deployment.

inspectEpochCompletion enumerates every logical partition from the pinned plan,
rejects absent or duplicate assignments, and transactionally reads the current
root, assignment and launch records before and after inspecting artifacts.
Expected identities and common code/DLL/image/input provenance must match.
Each accepted artifact is re-read and verified through EpochResultPublisher;
an accepted database row alone is insufficient. Missing or conflicting results,
cancellation, changed epoch or task identity fail closed.

The deterministic JSON evidence includes artifact references and per-partition
verification, plus its SHA256. KNOWN_ANSWER_CONFIRMED, REPORTED_SOLUTION and
NO_SOLUTION distinguish verified fixture answers from other outcomes. NO_SOLUTION
means no solution reported in this result set, not proof that none exists.

allReservationsStopped additionally requires root active=0 and every current
partition slot STOPPED. Complete results alone never release capacity. This flag
relies on durable watchdog records; it is not an independent ECS inventory.

The final transactional read is a point-in-time observation, not an atomic
workflow completion claim. A future callback must revalidate and conditionally
claim completion; this JSON must not be reused as execution authority. The helper
does not send callbacks, persist claims, stop tasks, refund budget or retry work.
Historical inspection of a no-longer-current/cancelled epoch deliberately fails.

## Workflow cancellation guard (2026-09-12)

Both transactional snapshots also read EXPERIMENT#<root>/METADATA and require
EXECUTION_QUEUED. This is the original admission/workflow identity, not the target
epoch experiment ID. Missing, terminal or unknown states fail closed, including
cancellation not yet propagated to the admission latch. This does not eliminate
the race after the final snapshot: conditional completion and callback routing
remain separate work. The existing 14A coordinator is not connected to this helper.
