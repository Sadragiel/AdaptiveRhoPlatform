# ADR 0022: immutable worker input registration

Status: accepted for local implementation; controller/IAM integration pending.
Date: 2026-09-09.

The metadata table gains INPUT#<workKey> records, separate from WORK leases.
Each record has schema_version 1.0.0, experiment_id, task_class,
configuration_hash and a pinned ArtifactReference (key, versionId, sha256,
bytes). Runtime validation rejects missing or mismatched identity and unpinned,
empty, oversized or cross-stage artifacts. Registry records are an internal
storage contract, not a new queue payload or scientific-manifest replacement.

The trusted controller first publishes and verifies an immutable stage input
in that stage's artifact prefix, then binds it before starting workers. Bind is
one conditional transaction: metadata has the expected queued stage/hash, no
work lease exists, and the input record does not exist. The adapter has no
overwrite or delete operation. Failed or uncertain writes propagate for caller
reconciliation; no unconditional retry. Retrying an identical bind is not yet
automatically idempotent and must compare stored registration first.

Worker resolve reads metadata and input in one TransactGet snapshot. Cancelled
or mismatched metadata rejects. Resolve returns a copy of the pinned reference;
ArtifactTransport still verifies bytes against the reference. This does not
prove scientific validity of the contents or bind configurationHash to raw file
bytes: validated scientific manifests and their constituent hashes remain the
next layer. Input content hash and experiment configuration hash are distinct.

## Integration and safety requirements

- Inject resolve only into WorkerPorts; runtime workers must not receive bind
  permissions. The controller needs scoped registration write permission;
  workers need scoped transactional reads. Derive actual IAM from completed IaC
  during 14A review, not by changing current AWS roles now.
- The current Step 13 workflow does not register these inputs or gate worker
  starts on registration. Do not deploy a worker until that producer sequence
  is implemented. A queue arrival alone is not sufficient to launch/claim work.
- Stage-local prefixes are retained. The future controller must validate and
  package upstream references under approved access rules; do not loosen the
  artifact transport to accept arbitrary cross-stage URLs.
- Cancellation may happen after resolve. Fenced lease heartbeat/completion and
  independent watchdog remain required. A snapshot is not a lifetime lock.
- SDK command mocks and runner composition tests are local evidence only, not
  proof of DynamoDB transaction isolation or live IAM authorization.
