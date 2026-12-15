# ADR0135: disjoint adaptive reservation and opt-in parent tail

2026-09-16. Accepted for LOCAL implementation only. Extends ADR0133/0134.
No AWS publication, deployment, IAM, funding or invocation authority.

## Additional reserve, not reused parent overhead

Preserve the entire already-debited scientific-v2 parent reservation, including
the original eight-start allowance and validator/observer overhead. Never infer
unused funds or refunds from stopped tasks. Reserve the adaptive controller's
entire maximum envelope additionally, under the SAME monthly counter CAS.
The combined parent+adaptive reservation must fit the existing 1,000,000microUSD
experiment cap; aggregate monthly reservations stay <=4,000,000microUSD.
A conservative guard also requires observed account cost + all monthly reserved
funds + this addition <=20,000,000microUSD. This may count already-billed reserved
work twice; do not silently subtract it. This is not an AWS invoice hard cap.

Cost model includes fixed 1vCPU/2GiB workers, IPv4, 60s watchdog lag, stop grace,
minimum billable duration, controller/gateway/watchdog/completion/admission Lambda
allowances including initialization, workflow transitions, and explicit positive
DynamoDB/S3/KMS/log/network/retention allowances. Controller fixed/per-tick/per-start
ceilings must cover these disjoint costs. Full controller maximum is reserved,
not just the calculated minimum. Worker starts never refund money.

Rates, Lambda settings and other-service request/byte estimates are REVIEW INPUTS,
not prices learned from a test fixture. Counts are minimum required allowances,
not proof that deployed invocation/request volume is bounded. Future host/IaC
review must prove those upper bounds, include denied/duplicate request costs and
shared/idle service costs, and verify actual memory/timeouts/pins. Therefore every
new grant remains adaptive_launch_enabled=false. No activation path exists here.

## Atomic disarmed admission

Only an INTERNAL adapter exists, with no public handler or AWS client factory.
A future trusted host must install the reviewed scope and digest; a worker cannot
submit its own review. Hashes bind evidence, but are not user authorization.
Check financial evidence age <=12h, same month, expiry, reviewed caps and runtime
deadline. Re-derive all ten prepared files using accepted upstream exact versions
and actual pinned C# create+inspect. Verify the immutable completion binding and
parent state. No active or previous legacy execution/reduction attempt is allowed.

One transaction checks parent digest/revision, workflow, shared parent admission,
four accepted ancestors, absence of completion/callback owners and monthly CAS.
It inserts exactly five records: funded admission receipt, parent ADAPTIVE_BINDING,
disarmed GRANT, actual initial SESSION and shared ADMISSION#child identity. Only
the monthly counter changes among existing records. Parent state, validator/
observer grants and global capacity are not edited. Grant includes prepared
controller execution/scope, gateway and watchdog scope hashes for later binding.

One acknowledged transaction or exact five-record read reconciliation can report
funding. Neither authorizes launch. Lost ACK never causes a second write. Partial
or changed grants require inspection, not retries/refunds. AccessDenied, including
during reconciliation, immediately propagates. No write SDK retries are allowed.
The reciprocal parent CAS and legacy absence-of-binding fence guarantee one mode
owns execution: legacy can win first, or adaptive can win first, never both.

## Two-reference parent tail

Separate offline builder leaves legacy/deployed ASL generators unchanged. Preserve
the four upstream stages and existing cancellation handling. Only adaptive execution
waits for a qualified launch function. Its callback carries both stage references.
The read-only completion gate checks both against the durable accepted pair and
fresh parent/session/grant/ancestry/workflow guards. On success install both normal
result references and finish; no legacy reduction task is reachable. No retries
or new task-launch primitive are added. This graph is NOT deployed or wired to a
public completion/launch handler yet.

## Evidence and limitations

See docs/verification/STEP14B_ADAPTIVE_ADMISSION.md. Actual DynamoDB Local CAS,
four-writer race, committed-but-lost ACK, concurrent legacy reservation, monthly
update and cancellation; actual C# state validation; independent Python ledger
recalculation and corruption rejection. Financial data and accepted ancestor
seeding are synthetic. Paired completion replay separately uses saved real worker
artifacts and Python23G=Q. No new worker/scientific experiment or AWS operation.

Remaining work: bound completion/launch/activation hosts, request-volume enforcement
and immutable per-campaign configuration loading; opt-in IaC and one mixed watchdog;
one rebuilt candidate; grouped cloud proposal and separately approved live run.
Upstream artifact versions/task-token hashes are only known during the pipeline:
do not solve this by ad-hoc redeployment mid-run. The trusted host must derive and
freeze runtime bindings inside a reviewed envelope, then load immutable scopes by
grant-bound references. Scope JSON from a worker is never authority. Full14B remains
IN_PROGRESS; no scientific pilot readiness or speedup is claimed.
