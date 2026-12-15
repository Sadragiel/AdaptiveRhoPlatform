# ADR0053: insert-only completion decision and root reservation fence

2026-09-12. Local implementation; not connected to deployed callback delivery.

commitEpochCompletionDecision constructs a fresh candidate internally, rechecks
the callback token fingerprint and deadline, then writes one DynamoDB transaction:
root epoch_completion marker, active workflow/callback conditions, current
assignments, STOPPED slots, exact accepted artifact/verification maps, and an
insert-only EPOCH_COMPLETION record. Candidate size is capped at64KiB. No callback
secret is stored in the record. Do not log raw SDK command inputs: the conditional
callback comparison necessarily contains the token.

Root active must be zero. The same root update rejects an existing completion
marker. EpochReservation rejects this marker both before and inside its own
transaction, serializing completion against new reservations. No starts, global
capacity or monthly budget counters are refunded or modified by completion.

Do not retry an ambiguous commit blindly. inspectEpochCompletionDecision reads
the decision and root marker transactionally and checks content hash/root identity.
It can report an already committed decision even after subsequent cancellation;
this is historical evidence, NOT current callback authorization. No callback has
been sent merely because a decision exists. No exactly-once external effect is
claimed. Delivery requires a separate guarded implementation and recovery tests.

There is no service-side wall-clock condition; time is checked immediately before
dispatch. Deployment must retain bounded SDK attempts/timeouts and delivery must
recheck its own deadline. Future reservation/transition APIs must preserve the
epoch_completion fence, not just rely on this helper.
