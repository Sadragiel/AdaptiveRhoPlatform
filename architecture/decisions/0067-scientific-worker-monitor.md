# ADR0067: scientific worker lifecycle monitor

2026-09-12, local-only. Reuse withEpochWorkerMonitor for bounded read-only checks
instead of adding a second polling implementation. The scientific adapter checks
its durable claim, attached task, active campaign/configuration, deadline and
consistent before/after state. Check before executing, poll every second, and
check again before returning a result. Poll failure aborts the child signal;
checks time out after5s through the existing monitor.

An independent local timeout enforces the supplied task deadline, no later than
the campaign deadline and within the registered per-stage bound (maximum600s).
The host must supply the ORIGINAL dispatch deadline and authentic task identity,
not values chosen by a message or a replaying worker. The initial store read
requires the host's bounded SDK configuration. The process adapter must honor
AbortSignal; arbitrary callbacks that ignore cancellation are unsupported.

Enter only after an acknowledged successful one-shot claim. Finding a historical
claim is not permission to execute again. This monitor is neither an ECS watchdog
nor RunTask/StopTask authority. It never accepts artifacts, sends callbacks,
retries a claim or releases capacity. Release still requires trusted ECS STOPPED
observation; killing a local child alone does not prove that an ECS task stopped.

Local actual-child cancellation/deadline tests and a real DynamoDB cancellation
test pass. Live ECS identity, dispatch wiring, independent watchdog, publication
and distributed aggregate remain integration gates before deployment.
