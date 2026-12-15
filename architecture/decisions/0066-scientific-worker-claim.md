# ADR0066: one-shot worker claim for scientific attempts

2026-09-12, local-only. A reserved, attached, active attempt can claim its process
once through an insert-only WORKER_CLAIM record. The transaction fences campaign
revision/digest, immutable input binding and absent own-stage completion. The
claim binds the attached task ARN and input digest, not a raw callback token.

Only an acknowledged successful claim permits the host to proceed with its
process-start checks. A lost reply is not launch permission, even if read-only
inspection later finds the claim. Duplicate claims fail. Recovery uses a fresh
bounded attempt after the old task is confirmed stopped; never delete a claim.
This is at-most-once admission to the process, not exactly-once execution: a
crash after claiming can mean zero useful work. Continuous cancellation/deadline
monitoring and authentic ECS task identity are separate host responsibilities.

New accepted stage results require the matching claim, both during verification
and transactionally at acceptance. Existing historical local accepted records
remain readable; they are not migrated or retroactively asserted to have claims.
Execution aggregate acceptance remains deliberately unavailable through the
single-stage result method. No deployed handler changed and no RunTask invoked.

Evidence: docs/verification/STEP14B_WORKER_CLAIM_LOCAL.md.
