# ADR0127: bounded signed worker transport, immutable publication and readiness

2026-09-16. Local implementation; no AWS deployment/run authority.

Build the worker host around ADR0124-0126, not the legacy fixed-two worker. Use
ECS task-role credentials only, cached until one minute before expiration, with
one metadata attempt and no operator/profile/static/web-identity fallback. Reject
alternate metadata URLs/tokens and changed credential paths. Do not log credentials
or signed headers. Pin installed Smithy dependencies explicitly and lock offline.

The HTTP client signs the exact JSON body for lambda/us-east-1, accepts only the
configured HTTPS Function URL, disables redirects, caps response bytes, and uses a
four-second total request bound including signing. There is no automatic retry for
403/429/5xx, ambiguous delivery, bootstrap or progress. Server persistence still
decides whether a sample is acknowledged; receiving HTTP200 alone is insufficient.
Local HMAC recomputation tests check the signature. Synthetic authorizer fixtures
do NOT establish that AWS accepts the signature or the proposed task-role mapping.

An ECS container can start before DescribeTasks says RUNNING or the controller
persists attach. Introduce separate read-only readiness request/response schemas,
leaving the original bootstrap/guard/progress contracts unchanged. The gateway
validates caller, dispatch, funding, task and current plan, but returns ready=false
for a valid starting task or missing attach. Ready=true additionally requires the
atomic live inbox guard. Neither result claims bootstrap. The worker probes at
most eight times within30s, one second between explicit false results. Any error
terminates the pass. Once ready, bootstrap remains a single insert-once attempt.
Pending epochs, cancelled/failed owners and stopped tasks never become ready.

S3 input reads require the dispatch's exact VersionId, owner, size and content hash.
The worker creates one content-addressed result with IfNoneMatch:*, AES256 and an
explicit SHA256 checksum; after successful PUT it re-reads the returned non-null
VersionId and verifies all bytes. No blind resend after timeout/409/412, no delete,
overwrite or unversioned fallback. Publication alone is NOT scientific acceptance:
the trusted collector still requires STOPPED, current fence, independent mathematics
and a durable receipt referenced by the actual C# session.

The new worker container contains Node22 and the actual .NET8 worker, uses the
existing digest-pinned base images, non-root65532 and an explicit runtime inventory.
Default command is an offline installed-file check, NOT an experiment. Task mode
requires explicit arguments and all four approved task bindings. Packaging and local
Docker build do not authorize ECR publication. A local image ID is not a registry
digest or a live deployment receipt. The reviewed task definition must pin the
gateway URL; the trusted gateway alias/version descriptor is still a deployment gate.

Cost inputs for later whole-campaign admission: <=8 readiness calls +1 bootstrap
+3 standalone guards +2 calls per progress sample (guard/append) = <=268 HTTP calls
per attempt at128samples. At most3 worker S3 calls (input GET, result PUT, verification
GET). Include gateway C# runtime, DescribeTasks, DDB reads/transactions, retries of
readiness ONLY, observer reads, public IPv4, stop grace, replacements and other five
scientific stages. Samples/interval remain frozen by the grant; select an interval
that can cover the admitted task duration without exhausting the sample cap.
These are request-count bounds, not a completed cost estimate or approval.

Official basis (consulted2026-09-16):

- https://docs.aws.amazon.com/lambda/latest/dg/urls-invocation.html — AWS_IAM SigV4.
- https://docs.aws.amazon.com/sdkref/latest/guide/feature-container-credentials.html
  — ECS relative credential URI.
- https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html
  — conditional PUT and conflict semantics.
- https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html — versioned reads.

Outstanding before AWS: actual gateway/controller runtime packaging and alias
descriptor, observer consumption, dynamic-owner orchestration/watchdog and six-stage
composition; offline IaC/IAM/cost review; one grouped proposal and separately approved
fresh-budget bounded live acceptance. Preserve old route/results/financial ledger.
