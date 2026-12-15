# 0100: remote finalization composition and remaining trust-boundary decision

2026-09-14. Local composition implemented, deployment prohibited.

User approved the recommended controller/live versus Lambda/immutable split on
2026-09-14. Local scope adapter now binds contract hash, canonical host scope hash,
snapshot revision/digest and execution file hashes to controller proof bytes.
The proof hash must itself arrive through authenticated controller binding;
self-declared worker hashes are not authentication. No live AWS checks are
claimed by the Lambda adapter. See scientific_validator_scope_v2.py.
Actual controller proof construction, authenticated transport binding and Lambda
packaging are still required before deployment; this approval grants no AWS writes.

finalizeWithRemoteValidatorV2 connects the existing finalizer, typed contract,
accepted-state fence and pinned synchronous invocation. STOPPED observations
precede semantic acceptance; remote errors and revision changes prevent commit
and callback. Deadline cannot exceed campaign deadline. Callback tokens are not
included in the validator contract. One in-memory invocation guard is NOT durable
deduplication: host reservation/uncertainty accounting remains required.

Evidence: npm run build PASS; npm test 487PASS in40.29s, exit0. Full Python
285PASS in8.75s, exit0. Added wire-to-real-semantic six-stage saved-data test.
Node finalizer tests use explicit store/Lambda doubles. They prove ordering,
not deployed transport or atomicity beyond the existing store implementation.
No AWS requests, images, deployments, tasks or experiments were performed.

Pending user review before concrete cloud host integration:
The approved Lambda role has S3 reads/logs only. Existing Python chain adapters
require trusted check_accepted/check_execution callbacks. A live DynamoDB/ECS
implementation inside Lambda would expand its permissions and change the
approved architecture. A no-op implementation would falsely claim provenance.

Recommended explicit split: controller verifies live accepted records, task
membership and STOPPED observations; constructs exact immutable scoped request;
checks state again after the response; conditionally commits. Lambda verifies
immutable artifact relationships and independent mathematical semantics under
that controller-authenticated scope. Its provenance scope checks must be named
and documented as such, not described as live database checks. Restrict invocation
to the controller; deployment pins scope/code/version. Include scope/provenance
identity in request hash. Test tampering, substitution and state-race rejection.

This is an architectural trust-boundary decision, not permission to invoke or
deploy. No new IAM rights requested. Alternative live checks inside Lambda would
need separate least-privilege IAM design and explicit approval; not recommended.
After decision: implement scope proof, host and serialization/package tests,
durable invocation budget/outcome accounting, then cloud approval gates.
