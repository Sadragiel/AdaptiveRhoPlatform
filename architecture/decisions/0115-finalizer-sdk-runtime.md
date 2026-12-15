# 0115: concrete finalizer SDK ports

2026-09-14, local only. The scientific finalizer now has a concrete SDK runtime
factory, separate from the unchanged legacy coordinator. Configuration supplies
immutable campaign/config/grant/scope hashes, account and two distinct qualified
Lambda version ARNs. Construction makes no AWS requests and never launches work.

S3 reads pin expected owner and non-null version, accept only the six stage
namespaces for the configured campaign/hash, and require HTTP200, exact version
and content length. The smoke profile caps outer manifests at262144 bytes and
objects at1MiB. Streams are bounded while reading and closed on success/failure.
Hashes and aggregate semantic limits remain checked by existing acceptance and
independent validator layers. Larger local research profiles are not authorized
by this runtime. Each read uses its invocation's deadline signal.

ECS observation requires the exact dev cluster and long task ARN, no partial
failures, one task with one named worker container, both STOPPED, and an integer
exit code. Existing finalization rejects nonzero exits. The runtime cannot run
or stop tasks. Callback uses the existing bound token after durable acceptance.

SDK retries disabled, us-east-1 only, short service I/O timeouts; synchronous
validator Invoke uses its existing longer bounded transport and abort signal.
Caller-supplied endpoint/credential overrides are not introduced. Runtime close
destroys all clients. No new IAM policy or cloud resource is created here.

Tests: TypeScript build and18 finalizer tests passed, including new owner/version/
stream checks, exact task identity, runtime construction and invalid pins. These
use SDK doubles, not live S3/ECS operation proofs. Production configuration
packaging, grant/time/profile freeze, infrastructure integration, publication
and approved cloud acceptance remain pending. No claim of Step14B completion.
