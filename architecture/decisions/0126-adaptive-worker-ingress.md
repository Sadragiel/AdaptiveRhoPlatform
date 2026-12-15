# ADR0126: IAM-authenticated task identity and a separate worker inbox

2026-09-16. Local implementation choice, not permission to create AWS resources.

Use a dedicated AWS_IAM Lambda Function URL for the adaptive worker gateway.
Identity comes from the platform-generated requestContext.authorizer.iam, never
from a body/header containing a task ARN. Pin account, role unique ID, function
version and URL domain. Derive the ECS task ID from the authenticated assumed-role
session; require its role ID/session and ARN to agree. The gateway independently
checks the stored dispatch, actual C#-validated session/current fence, funded grant,
deadline and DescribeTasks identity. A shared role name is not enough.

AWS documents that task-role assumed-role ARNs contain the task session name:
https://docs.aws.amazon.com/AmazonECS/latest/developerguide/security-iam-roles.html
Function URLs with AWS_IAM validate SigV4 and supply IAM caller identity:
https://docs.aws.amazon.com/lambda/latest/dg/urls-invocation.html
This composition is an implementation inference, not a live authentication proof;
the exact platform event must pass a bounded live check before enabling workers.

Function URLs attach to aliases, not numeric published versions. Use the fixed
worker-ingress alias with no weighted routing; independently pin/verify the alias
target in the approved deployment descriptor and compare actual functionVersion
from Lambda context. Do not create a circular template reference by placing the
function's own version in its environment. The composition must supply this
trusted descriptor separately; never accept a request-supplied expected version.
https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html

MANDATORY deployment gates: task role trust is ECS-only (no self/user AssumeRole);
worker InvokeFunction permission is restricted with lambda:InvokedViaFunctionUrl,
and InvokeFunctionUrl with lambda:FunctionUrlAuthType=AWS_IAM. No untrusted direct
InvokeFunction path may inject a forged requestContext. The handler also pins its
invoked version/domain. Raw HTTP headers cannot stand in for an authorizer. No
Function URL with NONE auth, API key substitute, stored access key or worker role
write to GRANT/SESSION/capacity/acceptance is permitted.
https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html

Bootstrap is an insert-once inbox claim bound atomically to session digest, funded
grant and fresh adaptive watchdog. A lost response never authorizes another
computation; re-invocation cannot return a second bootstrap. Append telemetry with
an atomic cursor plus immutable sample, under the same live guards. Exact sample
replay is read/reconcile only; changed sequence bytes are a conflict. ACK means
durably stored, not already used by the controller or mathematically accepted.
Pending epoch transitions permit already-owned work to drain, but not bootstrap.
The funded grant must freeze maximum_progress_samples and progress_interval_ms;
changing reporting frequency cannot silently expand the reviewed cost envelope.

The separate ADAPTIVE_INBOX partition namespace prevents worker-inbox permissions
from reaching governance rows. The gateway owns writes; the worker calls only its
URL and its mathematical DP-store adapter. Input/result S3 version binding and
worker HTTP transport, observer consumption, runtime packaging and IaC permission
checks remain explicit integration gates. Offline tests use synthetic authorizer
contexts and local DynamoDB; they cannot establish real SigV4 authentication.
