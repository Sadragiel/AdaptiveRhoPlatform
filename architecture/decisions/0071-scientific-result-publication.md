# ADR 0071: version-verified scientific output publication

Status: accepted locally; separate dev-role approach approved by user.
Exact policy/deployment review remains pending; no AWS changes applied.

Publish cloned, bounded output bytes after semantic validation. Prevalidate the
complete stage manifest before the first write. Store content-addressed files
insert-only, verify each exact returned version, then store/read the manifest.
Deduplicate identical file hashes within one publication. Check the host's
campaign guard and abort signal around each operation. Never retry uncertain
writes or turn a publication receipt into stage acceptance/callback authority.
Retain partial objects for later read-only reconciliation; no implicit cleanup.

The S3 adapter pins a host bucket and stage prefix, uses IfNoneMatch, AES256 and
SHA256, requires maxAttempts=1/us-east-1 for writes, propagates failures and reads
only explicit versions with bounded streams. Its tests use SDK doubles only.

2026-09-12 read-only IAM inspection found that the deployed execution worker
allows only jobs/execution/* and EXPERIMENT#* metadata operations. It has no
managed policies. Therefore this worker cannot run the scientific-v2 path as-is.
Do not broaden the legacy role implicitly. Obtain user approval for an isolated
scientific-v2 dev worker role/scope before applying any IAM change. Prefer exact
approved campaign keys and stage/ancestor S3 prefixes, not account-wide rights.
This is a cloud authority gate, not evidence that local development is blocked.
