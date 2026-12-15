# 0116: tie finalizer timing to the registered campaign

2026-09-14, local change only. Before allocating a validator grant, funding now
requires finalizer.workerWindowSeconds >= max(stage.taskDeadlineSeconds) +60
watchdog allowance +stopGraceSeconds. The previous independent profile could
understate worker time. Existing total900s and nested validator checks remain.
No workflow timeout, campaign bounds or monthly cap increased.

This configured allowance does not guarantee AWS scheduling latency. Recovery
may proceed only while the remaining original stage deadline allows it; twelve
funded dispatch slots do not promise twelve successful calls or an extra stage
timeout. Expired work must fail closed, not reset its clock.

TypeScript build and21 focused tests passed. The new disposable DynamoDB Local
script verifies actual funding/dispatch/recipient transaction expressions,
initial-before-resume, one-use claims and absence of raw callback tokens from
stored dispatch records. Command: node --import tsx
scripts/verify-finalizer-ledger-local.ts http://127.0.0.1:<PORT>.
It rejects non-loopback endpoints and uses synthetic credentials/data. The
temporary container was stopped and auto-removed; no AWS operation occurred.
Initial script top-level-await/CommonJS mismatch was fixed before the successful
integration run. No test data was written to the historical project.
