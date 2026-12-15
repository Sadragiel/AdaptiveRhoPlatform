# 0117: validated finalizer grant discovery

2026-09-14, user approved LOCAL implementation. Production host pins contain
campaign/configuration and validator version/code/scope, not own function ARN
or grantHash. Lambda context supplies the exact qualified invoked ARN. A
strongly consistent read selects only the configured campaign's existing grant.

Lookup checks funded/active state, six slots, exact version and validator pins,
campaign deadline, actual worker timing, and recomputes allocation and grant
identity. Campaign snapshots before/after the read must agree. Recipient still
transactionally fences the grant and dispatch immediately before side effects.
Trusted control metadata and its reviewed writer IAM remain the authority; a
hash is integrity evidence, not authentication. No event can select these pins.

New Lambda entrypoint reads bounded deployment-owned SCIENTIFIC_FINALIZER_PINS,
loads/validates the grant, constructs the existing runtime, sanitizes errors,
and closes clients/timers. No grant creation, task launch or fallback to $LATEST.
This removes the own-version/environment cycle without predicting version IDs.

Build and24 focused tests PASS. Three new lookup tests cover valid discovery,
tampering/revocation/version/scope/budget/time mismatches and snapshot changes.
The entrypoint compiles; live Lambda packaging/invocation remains untested and
requires separate approval. Prior full525-test evidence predates these additions.
Next: immutable deployment configuration and IaC, actual rate/time review and
controlled cloud publication/deployment. Step14B remains IN_PROGRESS.
