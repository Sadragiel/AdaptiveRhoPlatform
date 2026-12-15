# 0101: bind controller proof into remote validation request

2026-09-14, local implementation. No AWS changes or calls.

Remote finalization now requires a trusted host scopeHash and constructs an
envelope after store membership checks and state-fence preparation. Proof contains
inner request hash, scope hash, snapshot digest/revision, and execution file hashes
from the store-verified file map (null for other stages). Existing wire invocation
hashes the complete envelope, so the returned verdict binds both proof and request.
Python decodes strict bounded canonical base64 and passes the exact proof bytes
to the immutable-scope semantic adapter. All six stages exercised in tests.

The enclosing hash is integrity, NOT caller authentication. Production must only
allow the coordinator to invoke the pinned Lambda version. scopeHash must be
derived from the same frozen settings/images as the Python host, never worker
input. Missing scopeHash refuses before invocation. Scope acquisition and matching
cross-language scope serialization remain packaging/integration gates.

Evidence: npm run build PASS and four remote-finalization tests PASS. Full
Python303PASS, exit0. Tests use saved artifact graph, not new experiments.
No live Lambda/SDK/package verification is implied. Remain: concrete host,
serialization parity/package, durable invocation accounting, separately approved
cloud deployment and distributed validation. Step14B remains IN_PROGRESS.
