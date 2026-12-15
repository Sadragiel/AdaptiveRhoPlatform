# ADR0060: whole-campaign v2 start and cost accounting

Accepted by user2026-09-12, local implementation only.

New v2 campaigns have8total attempts,2concurrent and3execution attempts maximum.
Every reservation consumes a start, including unknown responses and retries.
Only matched trusted STOPPED observations may release capacity; they never
refund starts or money. Unattached uncertain reservations retain capacity.
Cancellation is monotonic; reconciliation may attach/release after cancellation
but cannot launch. Existing v1 envelopes and consumed IDs are untouched.

Conservatively reserve all8attempts at the longest reviewed per-stage deadline,
using existing1vCPU/2GiB pricing bounds, watchdog lag and stop grace. Bind all
six immutable images/deadlines and the rate snapshot in the envelope identity.
Keep USD1 dev experiment and USD4 dev monthly admission ceilings; USD20 account
budget unchanged. Single campaign reservation, no additional child debit.

Initial implementation is pure reducers and estimation, NOT durable admission.
Next host must atomically bind the monthly debit, complete state CAS, trusted
observations and workflow provenance. Stage readiness/leases remain separate.
Duplicate reservation replay is never RunTask retry permission. Cloud publication
and exact paid-test envelope still require separate review/approval.
