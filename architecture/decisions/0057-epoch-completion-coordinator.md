# ADR0057: resumable completion-only coordinator

2026-09-12. Local integration, not a replacement for running-worker orchestration.

advanceEpochCompletion takes the existing validated dependencies, resolves the
original root, and reads decision/artifact/send/ACK stages transactionally. Missing
predecessors fail closed. Existing decision must match the requested epoch/plan.
Without a send claim it executes only missing decision/publication stages and
the guarded sender. With any send claim it selects history reconciliation,
regardless of whether ACK exists. Each downstream helper revalidates its data;
the routing snapshot alone is never write authority.

No exceptions are converted into successful or pending completion. A later call
can recover committed writes with lost replies. An ambiguous send claim lacking
history remains unproven and cannot be cleared or resent. DELIVERED denotes the
callback result only, not the success of all subsequent workflow states.

This function assumes result/resource prerequisites are ready. It does not launch
workers, maintain heartbeats, replace tasks, choose epochs or poll indefinitely.
The original 14A coordinator/runtime remains unchanged until an explicit routing
adapter can provide those prerequisites without falling into the old result parser.
