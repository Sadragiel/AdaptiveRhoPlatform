# 0104: local Lambda runtime prototype built and tested

2026-09-14. LOCAL ONLY. No ECR push, deployment, IAM changes or AWS requests.

Built adaptive-rho-validator:local-runtime-20260914 from inspected dependency
base sha256:6c2d4f5b98f66d77f3b0a180b0f382960c8266b9e363d7d40440e9922741eaf5.
Manifest sha256:509b91e749cac4ed351f1ddf7e8df8335515a4d90b4391c80a5a10a8177261b0;
config sha256:3dcd824986526a018f92ca63fa532e5b3c436f627b23f282dfff2987ef780833.
Top-level pins boto3=1.43.93, awslambdaric=4.0.3. Resolved botocore1.43.93,
jmespath1.1.0,s3transfer0.19.2,simplejson4.1.2,snapshot-restore-py1.0.0,urllib3=2.7.0.
Full transitive wheel/hash lock remains REQUIRED before publication. Public
PyPI packages downloaded in Docker build only; local venv unchanged.

AWS entrypoint builds S3 SDK client with bounded timeouts and disabled retries,
loads a fixed /app/validator-scope.json with deployment hash, and caches the
application. No event-selected paths. Runtime returns bytes; actual installed
RIC4.0.3 marshaller tested to preserve bytes (application/unknown content type).
Node transport checks payload bytes; real Lambda Invoke verification still pending.
Reference: https://docs.aws.amazon.com/lambda/latest/dg/python-image.html

Container tests: network none, read-only root, non-root65532, cap-drop ALL,
no-new-privileges,1CPU/2GiB,256MiB tmpfs. Nine handler tests include all six
scientific stages with explicit local S3 doubles. RIC/import parity PASS.
ONNXRuntime warned about inability to persist telemetry ID on read-only root;
used in-memory ID. No network available. First inline shell parity command had
quoting SyntaxError, fixed without modifying application or security controls.

Not deployable as-is: scoped campaign file not packaged, complete wheel lock and
runtime API end-to-end test pending. Durable invocation accounting and cloud
approval gates remain. Do not publish this prototype or assume old deployment
authorization covers the new Lambda. Step14B IN_PROGRESS.
