# ADR 0072: isolate worker claim writes from campaign control records

Scientific worker claim record version is now 14B.scientific-worker-claim.3.
Key: pk=SCIENTIFIC_WORKER_CLAIM#campaign#stage, sk=attempt. Control/input/dispatch
and accepted result rows remain in SCIENTIFIC_CAMPAIGN#campaign unchanged.
Worker IAM draft grants PutItem only on its campaign/stage claim partition.
GetItem and ConditionCheckItem cover control and own claim partitions; there
are no worker UpdateItem/DeleteItem or control-partition PutItem grants.

Claim transaction still fences active campaign/input/result conditions and
insert-only ownership. An additional condition rejects any old .2 claim under
the historical control partition. No legacy deletion, claim reset, silent
fallback or migration replay is allowed. Existing completed result reads remain
unchanged; old unfinished attempts require host reconciliation, not rerunning.
The draft does not isolate attempts within one stage, nor prevent a compromised
worker from overwriting its own claim partition. It does separate that worker's
writes from accepted scientific results and campaign budget/control records.

Local DB restart/concurrency/lost-response/legacy replay and real training passed.
This is not deployed. AWS policy simulator verification was attempted read-only
and denied for missing iam:SimulateCustomPolicy on the deployment role. No further
AWS operations after that denial; resume the simulation after user grants it.
