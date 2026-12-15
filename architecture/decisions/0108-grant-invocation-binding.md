# 0108: enforce grant pins at claim and reconcile without retries

2026-09-14. Local changes only, no AWS calls or writes.

Verification: TypeScript build PASS; full npm test500PASS in46.27s, exit0.

Finalizer passes exact function ARN, code/scope/configuration hashes, campaign,
stage, payload hash and deadline to claimInvocation. Ledger transaction checks
these against funded grant plan and rate expiry, then inserts the same identities
into the stage claim. A grant for another function/version or configuration cannot
authorize this claim. SDK tests inspect actual transaction values; live DynamoDB
condition behavior remains a cloud/local-emulator integration gate.

Read-only inspect uses strongly consistent GetItem and reports ABSENT or
CLAIMED_OUTCOME_UNKNOWN. Both explicitly deny retry authorization. Unknown cannot
prove Lambda ran or did not run. Foreign grant/payload and unsupported outcomes
fail. This is conservative inspection, not a full outcome-resolution workflow;
durable verdict/accepted-result reconciliation is still pending.

Production host still must wire a concrete ledger to the finalizer and verify
published function memory/timeout/code/scope against the reviewed budget plan.
Rates and cloud cost envelope need review before any paid invocation. No runtime
configuration or IAM rights were changed. Step14B remains IN_PROGRESS.
