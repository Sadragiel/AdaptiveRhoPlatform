# ADR0064: portable CPU training stage

2026-09-12, local-only implementation. No deployment or launch authority.

The scientific training worker calls the existing trainer API with an explicit
task workspace instead of searching upward for AdaptiveRhoPlatform.sln. Inputs
must be materialized at artifacts/generation and artifacts/evaluation; output
is artifacts/training. The trusted host remains responsible for exact-version
artifact verification, campaign/input binding, process deadline, memory limit,
cancellation, output publication and acceptance. The worker does none of those
cloud control operations and must not be wired directly to arbitrary queue data.

Current fixed smoke bounds: CPU only, at most40 dataset rows,100MB inputs,
hidden8,epochs2,patience2,topK1,three distinct seeds. Existing grouped split and
input-manifest checks precede training. Normalization remains train-only. ONNX
validation must succeed before writing v2-training-lineage.json. Input inventory
and configuration hashes are rechecked before that receipt is written.

An exclusive training-started marker is created before training; it is retained
on both success and failure. Retrying requires a fresh reserved attempt/workspace,
never deleting the marker or overwriting an existing model. Receipt creation is
not cloud stage acceptance. A failed attempt may contain files but no receipt.

Real Windows and network-disabled Linux container runs passed with the same
small fixture. The Linux test uses a pinned cached Python image and read-only
mounted source/input directories; this does not establish immutable production
image provenance. Publishing a new self-contained image remains a separate gate.
