# ADR0068: composed scientific worker bootstrap

2026-09-12. Local implementation, not enabled in deployed CLI or IaC.

bootstrapScientificWorkerV2 composes existing metadata discovery, verified
materialization, one-shot claim and lifecycle monitoring. It never accepts a
task ARN from queue data. Metadata must match trusted host cluster, task
definition, image,1CPU/2GiB allocation and RUNNING status, and the discovered
task must already be attached to the reserved attempt.

Host expectations and original deadline MUST originate in approved immutable
dispatch/runtime configuration. Supplying arbitrary expectations from a queue
is unsupported. The adapter bounds preparation and execution by that deadline,
checks campaign/image/configuration, materializes exact inputs, claims once and
runs the host-supplied signal-aware handler under the scientific monitor.

A lost claim reply cannot be reconciled into a new process start. A replay may
leave a new diagnostic workspace but cannot execute twice. No callback token is
passed to the process handler. No RunTask, output publication, completion or
capacity release occurs in bootstrap. Host still needs the durable dispatch
binding, concrete handlers/publication and independent ECS watchdog integration.

Metadata tests use explicit doubles. Local DynamoDB integration exercises the
actual composed bootstrap and a real child process, not a live ECS task.
