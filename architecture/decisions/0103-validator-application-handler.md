# 0103: composed raw-byte validator application handler

2026-09-14. Local-only composition, no cloud writes/invocations.

make_handler loads deployment-pinned scope at initialization, requires actual
S3 client configuration with total_max_attempts=1, connect_timeout<=3 seconds and
read_timeout<=5 seconds. It checks Lambda remaining time with a10-second margin,
then connects the bounded wire codec, controller envelope, immutable provenance,
versioned S3 reader and real six-stage scientific dispatch. S3 reads use explicit
versions and expected owner; worker input cannot choose deployment configuration.
Wire deadline is checked around reads and mathematics. Native math still requires
the separately configured Lambda hard timeout. Request-time error details are
sanitized; no raw tokens/artifacts are logged, no writes or retries occur.

Evidence: nine new handler tests exercise all six saved stages with an explicit
S3 double plus SDK retry rejection, low-time rejection and error sanitization.
Full Python318PASS in10.37s, exit0. Docker29.6.1 Linux available. boto3, botocore,
awslambdaric not installed in the current local venv; pinned container dependencies
must be prepared before testing an actual Lambda runtime. Do not confuse raw-byte
application handler with an AWS Python-runtime entrypoint or deployable package.

Remaining: runtime/dependency packaging, exact response serialization and image
test, real SDK factory/deployment config loading, durable invocation cost/outcome
accounting, reviewed cloud publication/deployment/live-validation gates. Existing
IAM/deployment scope unchanged. No approval for new AWS resources inferred.
