# ADR0061: atomic v2 campaign accounting

Local implementation2026-09-12 under accepted ADR0060; no deployment authority.

Register a new v2-prefixed campaign with one DynamoDB transaction: shared
MONTH#/EXECUTION_RESERVATIONS debit, shared ADMISSION# identity claim marked
SCIENTIFIC_CAMPAIGN_V2, and a separate SCIENTIFIC_CAMPAIGN# state record.
The ownership marker prevents later legacy insert-only admission from debiting
the same identity. Existing legacy states are never rewritten or reinterpreted.

Changes use revision+digest CAS. Global capacity updates use the existing
EXECUTION_GLOBAL/CAPACITY counter atomically with campaign state. Release needs
a matching STOPPED observation; duplicate release never decrements twice.
Cancellation is monotonic; reservation rechecks deadline after capacity read.
Monthly accounting uses USD4 existing cap and no refunds; child stages never
register separate campaign debits. Rates/images remain immutable registration
bindings. Historical reads work after rates expire; new reservations do not.

Disable SDK write retries. A lost response is reconciled via read-only inspect;
successful reservation or replay is not RunTask authority. Methods implement
accounting persistence, not trusted ECS observation validation, workflow
ownership, stage readiness, input verification, leases or dispatch. These must
be integrated/tested before any cloud deployment. The new marker is intentionally
not handled by old admission/watchdog scans; a v2 watchdog is required first.
