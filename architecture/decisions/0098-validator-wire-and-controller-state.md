# 0098: bounded validator wire and controller-owned state fence

2026-09-14. Local implementation only. No AWS requests or changes.

The invocation transport pins a numeric us-east-1 Lambda version, synchronous
RequestResponse, immutable request bytes/hash, deployment code hash and deadline.
It accepts only a bounded exact success response from the expected executed
version. Unknown outcomes propagate without retries. Deployment verification of
the version's code identity remains required; echoing a hash is not authentication.
The production SDK must disable retries and use the provided abort signal.

Python wire codec verifies bounded base64 bytes, duplicate-free JSON, exact
request hash, host code hash and deadlines before/after a host semantic callback.
It is NOT the Lambda handler. It returns exact compact response bytes; the future
runtime integration must preserve that encoding (avoid double-encoding a string
or assuming the managed Python runtime uses compact separators). This is a
mandatory interoperability test before publishing, not an accepted workaround.

Controller state checker uses ScientificCampaignStoreV2 inspect/completed ports
to re-read accepted versions and campaign revision/digest/canonical state. Real
store methods use strongly consistent reads. It detects cancellation/expiry and
ancestor replacement around invocation. These reads do not create a lock: the
existing acceptance transaction must still fence state/accepted inputs at commit.
Python needs no new DynamoDB access. Its future host must distinguish immutable
coordinator-authenticated scope checks from live database checks; do not pass a
no-op callback and claim it proves live acceptance or task STOPPED provenance.

Evidence:
- npm run build: exit0 after all TypeScript additions.
- npm test: 478 PASS, exit0, 46.17s (includes ten invocation tests, before the
  three new state-check tests were added).
- npx tsx --test test/scientific-validator-state-v2.test.ts: 3 PASS, exit0.
- PYTHONPATH=python .venv/Scripts/python.exe -m pytest python/tests -q --tb=short:
  278 PASS, exit0, 13.43s (nine new wire tests).
- Tests use explicit local doubles, not deployed Lambda or live DynamoDB.
- Default sandbox npm failed EPERM on the user nvm directory; approved elevated
  local test execution succeeded. No sandbox security configuration changed.

Remaining integration work: typed trusted six-stage request builder; concrete
semantic host composition and execution provenance; bounded Lambda packaging;
real SDK invocation with pinned deployment metadata and serialization parity;
coordinator acceptance transaction integration; invocation cost/reservation and
uncertain-outcome accounting; reviewed cloud publication/deploy/live-test approval.
The opaque wire contract is transport-only and must not be exposed directly to
workers. No Step14B completion, scientific launch or pilot approval is implied.
