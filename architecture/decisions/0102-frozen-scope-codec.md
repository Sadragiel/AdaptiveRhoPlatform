# 0102: deployment-pinned scope bytes and cross-language parity

2026-09-14, local only. Frozen scope loader requires exact byte hash, canonical
ASCII JSON, complete six-image inventory and five settings documents (execution
has no separate settings). Every decoded settings document has its own hash and
16KiB bound; total scope <=128KiB. Unknown fields, missing stages, noncanonical
encoding, mutable settings and hash substitution fail. Loader receives bytes and
expected hash from the host, never an event-controlled path.

Node canonical encoder intentionally supports only nested ASCII-string/boolean
objects required by this schema. Real subprocess test sends Node-produced bytes
to Python load_scope_bytes and verifies identical scope hash. Minimal '{}' stage
settings in that codec test prove encoding only; semantic stage validators still
reject settings outside the approved profile. Saved real settings roundtrip also
tested in Python.

Evidence: TypeScript build PASS, two new Node tests PASS (including real Python
subprocess); full Python309PASS, exit0. No cloud calls, dependencies downloaded,
images built/published, experiments or historical edits.

Remaining host work: acquire frozen file from pinned deployment configuration,
wire concrete bounded S3 client and deadline, Lambda runtime serialization/package
test; then durable invocation accounting and separate cloud approvals. Scope
codec is not itself a deployed handler. Step14B IN_PROGRESS.
