# ADR0042: per-task epoch watchdog reconciliation

2026-09-12. Local-only adapter; not yet wired into the scheduled inventory loop.

reconcileEpochTask independently DescribeTasks for an exact scoped task ARN, rejects
ambiguous tags and validates root/target provenance against persisted expectation,
dispatch and slot. ExperimentId/ConfigurationHash retain original root identity;
EpochId/EpochExperimentId/EpochConfigurationHash/WirePlanHash/DispatchHash identify
the scientific target. startedBy and task definition must match the pinned token
and descriptor. Missing/mismatched proof errors without release or a health claim.

Only observed STOPPED permits attach/release on the original root and global
capacity through existing conditional DurableAdmission operations. An already
STOPPED slot must have the same task ARN; replay cannot release twice. Lost release
response propagates and the next observation reconciles committed state. Starts
and monthly reservations remain unchanged; this is not a billing refund.

Nonterminal cancelled, expired or stale-epoch tasks get a persisted stop intent
before StopTask; they are not released until later STOPPED observation. Stale epoch
alone does not latch the current root and thus does not cancel the new epoch.
External root cancellation is latched before stop. Original grace timestamp is
retained across retries. ACTIVE is only this task's observation, not cluster health.

The inventory loop must route epoch-tagged tasks here, handle unknown/invalid tasks,
aggregate failures and only then write a healthy heartbeat. This routing and IAM
review remain before deployment; the old scheduled handler is unchanged. No live
RunTask or StopTask is authorized by these local tests. ECS responses are doubles;
the added eighth local phase uses real DynamoDB attachment/release, injected lost
commit reply and repeat observation to prove original-root accounting changes once.
