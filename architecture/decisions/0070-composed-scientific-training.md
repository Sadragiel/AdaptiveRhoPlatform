# ADR 0070: real training inside the scientific worker lifecycle

Status: accepted for local integration; no deployment authority.

Use a trusted host-owned Python executable/source root and a fixed isolated
launcher. Queue data cannot supply executable, Python code or environment.
The existing bounded process runner strips cloud credentials and kills the child
on cancellation/deadline. Thread counts are fixed before numerical imports.
The immutable dispatch supplies stage settings; the training handler checks the
experiment identity before executing. Python retains the reviewed 40-row,
three-seed smoke bounds and validates the exported model. The host inventories
bounded regular output files and verifies configuration, receipt and model hashes.

The handler is composed with bootstrapScientificWorkerV2, so materialization,
one-shot claim and campaign monitoring precede actual training. A local DynamoDB
restart integration accepts the new result only after child exit, an explicit
STOPPED observation double, and a second model validation. Selection references
to the original fixture model are deliberately rejected, not silently rewritten.

Output inventory is not publication or acceptance authority. S3 versions, image,
ECS metadata and STOPPED are doubles in this local integration. Source paths are
trusted development mounts, not a reviewed self-contained production image.
The v2 dispatcher/watchdog and execution aggregate remain separate live gates.
