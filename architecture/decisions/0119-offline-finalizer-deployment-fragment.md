# 0119: offline finalizer deployment fragment

2026-09-14. Added four isolated resources: dedicated IAM role, seven-day log
group,512MiB concurrency1 Node22 function, and immutable version. ZIP bucket/key/
version and base64 SHA256 must agree. Host pins omit own version/grant to avoid
self-reference. No automatic trigger, invocation grant, workload or legacy
resource modification. Fragment is not a deploy command or cloud authorization.
Actual source packaging, validator version, timing/budget and live inventory
must still be reviewed; tests use synthetic source/version identifiers.

Build and25 finalizer tests PASS. Actual DynamoDB Local integration rerun with
new grant partition PASS; disposable container auto-removed after stop. This
supersedes ADR0118's pending local integration note. AWS ValidatePolicy returned
findings:[] for the same candidate IAM generator, using preview pins.

Cloud compatibility GetItem presence check for known campaign's legacy grant
returned AccessDenied for dynamodb:GetItem on dev control table. Only pk/sk were
projected. No existing record was read, migrated or overwritten. Stop all AWS
requests pending scoped read permission; don't infer the grant is absent.
