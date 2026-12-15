# ADR0129: installed adaptive host and official Lambda runtime bridge

2026-09-16. Local Option A implementation, not AWS publication/deployment/run authority.

## Decision

Package the existing actual C# controller, trusted Node gateway and independent
stdlib-only Python equation verifier in one Linux/amd64 image. Do not implement
a second scaling heuristic. Keep the default command an offline self-check.
Use the official Python Runtime Interface Client already present in the pinned
validator image, with a small Python-to-Node bridge. No custom production Runtime
API polling client and no scientific training dependencies in the host image.

AWS documents using a non-AWS base image with the Python Runtime Interface Client;
this is the compatibility approach, not a claim that this image is deployed or
has passed live Lambda validation. See [AWS Python container guidance](https://docs.aws.amazon.com/lambda/latest/dg/python-image.html)
and [Lambda image requirements](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html).

The fixed managed closure has 13 DLL/deps/runtimeconfig files, all hash-checked
before invoking `adaptive-session`; unrelated native ONNX payloads are omitted.
The independent verifier has four separately pinned source files. Actual container
tests must verify both paths, not merely assert that the binaries are present.

## Authority boundary

The gateway handler is the only production entry implemented in this checkpoint.
It reads a size-limited image-installed scope whose full bytes are pinned by a
deployment environment hash. Scope fixes campaign, grant, worker runtime, task
role ID, Function URL alias/version/domain and telemetry bounds. Events cannot
choose table, endpoints, runtime mode, grant or executable. Factories clone their
configuration to prevent later caller mutation from retargeting a warm handler.

Invocation context comes from the official RIC, not the event. Only Lambda's
temporary environment credentials are used by the trusted Node host. Region and
endpoints are fixed; SDK retries are disabled. The C#/equation child adapters do
not inherit AWS credentials. The Python bridge excludes operator profiles and
preload options and returns sanitized errors. Time and input/output limits apply.

Existing platform-IAM/task/fence/grant/session validation and DynamoDB inbox
transactions remain authoritative; the host adds binding rather than replacing
them. Future deployment MUST use AWS_IAM Function URL access to the qualified
worker-ingress alias and deny workers direct Lambda invocation. A crafted direct
Invoke payload is not acceptable proof of platform IAM authentication.

There is deliberately no `/app/gateway-scope.json` or gateway scope hash in this
generic local image. A separate reviewed deployment binding must install them
and select the RIC entrypoint. Their absence is tested to fail closed.
The offline verify handler must never become worker ingress. No controller tick
handler/scheduler, grant writer or deployment integration is implied by packaging
the controller engine. Those are the next integration tasks.

## Evidence and limits

The final package runs with network disabled, read-only filesystem, non-root user,
all Linux capabilities dropped, no-new-privileges, 512MiB and one CPU. Actual
official RIC invokes the bridge/Node/C# stack; missing gateway scope rejects via
the RIC error endpoint. A changed controller pin rejects before computation.
Installed Release controller replays four recorded synthetic observations and
matches entire prior Debug-controller states, including the 1->2 proposal.
Independent Python verifies the prior TRAIN fixture's 203G=Q result. No new
scientific measurements, authentication-in-AWS or cloud scaling claim follows.

See `docs/verification/STEP14B_ADAPTIVE_HOST_RUNTIME.md` for immutable package,
image and verification identities and test results. Existing fixed-two cloud
route, old evidence and real financial ledger remain unchanged.
