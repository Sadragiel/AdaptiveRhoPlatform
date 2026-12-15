# ADR0139 — Cycle-free adaptive host publication

2026-09-17. Implemented and tested locally; NOT deployed. Extends ADR0136-0138.
No cloud publication, IAM change, deployment, funding or invocation authorization.

## Problem and decision

A Lambda's immutable environment cannot contain its own not-yet-assigned numeric
version, or the future numeric versions of mutually dependent peer functions.
Changing the environment after publication creates another configuration snapshot;
assuming the next number does not solve this dependency. AWS documents immutable
version configuration and assigned version numbers in [Lambda versions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-versions.html).

Separate deployment-time constants from runtime release binding. New opt-in
`14B.adaptive-registry-deployment.2` stores one parent/child, worker runtime/image,
inventory and validator hashes, controller execution name, worker RoleId and URL.
It has NO functionVersion fields. The existing concrete v1 profile remains valid
and remains the format of the launch envelope and funded runtime package.

At invocation, obtain the own numeric version ONLY from trusted RIC context,
cross-check reserved Lambda environment/temporary credentials before SDK clients,
then authenticate a gateway caller before any registry lookup. Load the existing
immutable, grant-anchored runtime registry for the deployed parent. Resolve peer
versions from that registry, validate ALL original binding constraints, then require
the running own version to equal the registered version before domain effects.
No event field or worker-provided locator can select a release. No additional
service, mutable "latest" pointer, parameter-store lookup or SDK call is added.

Only a genuinely absent registry allows the mixed watchdog's pre-registration
legacy-cleanup path. Corrupt/denied data and version drift never select fallback.
Publication readback and qualified invocation IAM are still mandatory. Context
checks are not substitutes for IAM; an event's claimed execution ARN is not caller
authentication. Direct untrusted gateway invocation must stay forbidden.

## Launch self-binding

The launch capsule had the analogous cycle: its version-pinned S3 bytes contained
the qualified ARN of the Lambda whose environment pinned those bytes. Capsule v2
has EXACTLY two explicit self-binding slots: envelope.invokerArn and
serviceReview.invokerArn. Builder input omits both fields; it does not invent a
version. The slot is `$AWS_LAMBDA_INVOKED_ARN`, NOT general string interpolation.

The installed host first validates trusted context against Lambda credentials,
then reads and verifies the original S3 VersionId/bytes/hash. It checks the raw
review hash, expands only the two slots, recomputes the derived review/envelope
hashes, and runs the unchanged complete envelope and financial-evidence validators.
The original capsule digest remains the S3 descriptor; the deterministic expanded
hashes are the ones recorded by admission/start. Unrelated versions, financial
amounts, rates, deadlines, scientific settings and source hashes cannot change.

This mechanism does NOT authorize every published copy of a function: final
readback, specific qualified workflow targets and IAM must permit only the reviewed
version. Existing durable at-most-one start/admission fences remain independent.
V1 capsules retain exact concrete-ARN checks. No added SDK calls, extra budget
allowances, implicit paid-run approval or renewal of stale evidence.

## Staged IaC

Pure configured-host builder consumes the approved foundation plus a version-free
AWS profile and exact Linux/amd64 image digest. It adds 13 resources: one gateway
version and three sets of role/log/function/version (controller, watchdog,
completion). Only gateway Code/Environment change among existing resources.
Four functions stay reserved-concurrency0; new roles have own-log writes only.
Foundation alias/URL, worker task/role, old watchdog and parent workflow stay intact.
The 4KB aggregate environment limit is checked, following [Lambda environment variables](https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html).

A pure readback gate materializes the concrete profile from observed versions,
not counters or a predicted version1. The launch function is configured later,
after the qualified controller workflow exists. This is a required publication
dependency, not an extra scientific run. Remaining cutover includes precise
runtime permissions, one watchdog target with alarm continuity, gateway alias,
parent adaptive tail, and fresh financial/run approval. They are not included in
the configured-host builder and must not be implied by its test PASS.

Account-normalized previews are NOT deployable. Reconstruct profile and inventory
hashes with the actual account in memory; do not just replace text inside already
hashed environment strings. Retain all old versions and experiment data.

Evidence and proposed authority: docs/verification/STEP14B_ADAPTIVE_VERSION_BINDING.md
and docs/aws/STEP14B_ADAPTIVE_HOST_RELEASE_PROPOSAL.md.
