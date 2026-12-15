# ADR0074: monitored training and selection with publication

runScientificPythonStageV2 composes pinned dispatch, input materialization,
metadata discovery, isolated one-shot claim, real training/selection and output
publication. The lifecycle monitor and deadline stay active through reading
output bytes, object upload/readback and final manifest publication. The host
checks output hashes before publishing. No callback or result acceptance is
performed by this component; trusted acceptance still requires STOPPED evidence
and semantic validation. Local ECS/image/version observations remain doubles.

Both concrete handlers use the bounded credential-stripped Python launcher.
Selection checks its receipt against the materialized model hash and requires
six validated policy outputs. Training's public handler API is preserved.

The real-training local DB harness now continues into actual selection using
the newly accepted training reference. Old-model selection inputs are first
rejected; the new selection body explicitly carries the new model's ancestry.
Four stages are accepted, but generation/evaluation are audited fixture replay;
only training and selection execute anew. Execution aggregate and reduction are
not accepted and no new solver outcome is claimed.
