# 0110: pre-acceptance recovery without another Lambda invocation

2026-09-14, local only. resumeValidatedStageV2 has no invoke or invocation-claim
port. It performs the existing workflow/task observation and acceptance checks,
rebuilds the exact controller-scoped request from current accepted ancestry and
unchanged snapshot, and compares all receipt identities and expected response
hash. Receipt must be read from the exact durable funded claim. Stage commit
retains the normal conditional store fence and callback path.

Original validator deadline is part of request bytes; recovery may happen after
that deadline if the campaign remains active and the exact verified receipt was
already recorded. It does not start new compute. Snapshot/configuration changes
make the proof hash differ and reject reuse. Already committed stage recovery
must use callback reconciliation, not this pre-acceptance function. Missing or
UNKNOWN receipts never authorize acceptance or reinvocation.

Evidence: TypeScript build PASS; nine finalization/recovery tests PASS, exit0.
New scenarios simulate lost write acknowledgement with durable receipt present,
then demonstrate observe/commit/callback without invocation; altered snapshot or
response digest blocks commit. Store/transport are explicit local doubles.
No AWS writes or invocations. Production host binding, reviewed rate/runtime
configuration, scope packaging and approved cloud tests remain.14B IN_PROGRESS.
