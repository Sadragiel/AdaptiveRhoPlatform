# 0112: approved separate scientific finalizer, local time/cost profile

2026-09-14. User approved LOCAL dedicated finalizer design; no AWS mutations.
Legacy coordinator/gate remain unchanged.

Finalizer profile specifies512MiB, bounded timeout/init allowance, dispatch slack,
worker window and validation/commit margin. It checks validator timeout+init+margin
fits finalizer timeout, then worker window+finalizer init+timeout+dispatch slack
fits the existing900second stage. Validator time is nested, not double-counted.
Worker window must cover all worker startup/stop/delivery costs; production binding
to actual worker envelope remains mandatory before grant admission.

Budget includes six validator calls AND up to12finalizer calls (initial and one
recovery per stage). Finalizer billed waiting time is included, at512MiB using
rounded-up reviewed per-GiB rates. Remaining service overhead is preserved. This
is a conservative local profile, not approved live settings. Durable finalizer
invocation cap and trigger retry controls must enforce12before deployment; the
cost model alone cannot enforce an invocation limit. Extra recovery needs review.

Tests use synthetic prices/profile: worker600s,finalizer120s+30sinit,30sslack,
validator60s+30sinit+15smargin =>780s stage. Allocation39618microUSD is synthetic,
NOT an AWS quote. Budget tests changed synthetic overhead to50000; no actual
campaign or monthly limit changed.

Build PASS; seven profile/budget/funding tests PASS. Remaining: concrete dedicated
host entrypoint/IaC/trigger, runtime-bound verification, durable finalizer admission,
production config/pricing and cloud gates.14B IN_PROGRESS.
