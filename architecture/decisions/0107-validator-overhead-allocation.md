# 0107: allocate validator slots inside already-reserved campaign overhead

2026-09-14 local implementation, no AWS calls. allocateValidatorBudgetV2 uses
reviewed rounded-up integer microUSD rates, fixed2GiB, bounded function timeout
plus explicit billed-initialization allowance and request price. Six maximum
invocations plus a nonzero other-service reserve must fit registered overhead.
No free-tier assumption. Function version/code/scope/rates/deadline participate
in allocation identity. Tests use synthetic rates, not actual AWS pricing.

fundValidatorGrant requires a matching, uncancelled campaign before any attempt.
The transaction fences its existing state revision/digest/canonical and inserts
one grant. GrantHash binds campaign/configuration/allocation. No monthly update:
the campaign already reserved its overhead at registration. Duplicate grant
creation fails instead of spending the same overhead twice. The remaining
other-service reserve must be sufficient in the reviewed campaign cost model;
arbitrary caller-supplied rates are not a production pricing authority.

Evidence: TypeScript build PASS; five focused allocation/funding tests PASS.
Store inspection/SDK in tests are explicit doubles, not live DynamoDB proof.
Actual rates, deployment memory/timeout/init bound and remaining overhead require
prelaunch review. Full campaign admission wiring, grant-to-invoke pin enforcement
and reconciliation remain. No grant created remotely. Step14B IN_PROGRESS.
