# ADR0054: publish completion decision for original-workflow callback

2026-09-12. Local implementation; no callback delivery or runtime wiring.

CallbackTransport.complete accepts a versioned artifact under the original work
identity, not a DynamoDB decision or target-epoch artifact path. Publish canonical
completion candidate bytes under the original experiment/configuration after
checking the persisted decision equals fresh completion evidence. Read back the
exact object version and compare bytes before pinning its reference.

Reinspect workflow/results after publication, recheck token/deadline, then pin
EPOCH_COMPLETION_ARTIFACT insert-only with conditional root, decision, metadata and
callback checks. S3 publication and database pinning are not atomic: a failure
may leave a content-addressed object without a pin. Never infer delivery from it.

reconcileEpochCompletionArtifact reads the stored decision, verifies pin scope
and reads the pinned version again. Lost pin replies recover without another
write. Historical recovery does not prove the workflow is still active or grant
callback authority. All existing cancellation/timeout checks remain required at
dispatch. Do not log SDK inputs containing task tokens. No old coordinator parser
or callback envelope schema is changed; its payload remains an artifact reference.
