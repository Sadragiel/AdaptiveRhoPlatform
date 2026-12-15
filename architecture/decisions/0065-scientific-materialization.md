# ADR0065: verified inputs to a private worker workspace

2026-09-12, local-only. materializeScientificInputsV2 reuses the accepted-input
verifier, caches exact-version bytes, then creates a unique private workspace.
Only validated stage/file names are used below artifacts/<stage>. Files are
created exclusively, with read-only file mode where the OS enforces it. Host
must supply a private base; the helper is not secure against a privileged local
process replacing its files. Windows short parent paths are canonicalized.

Combined inputs retain the100MB limit; cached bytes including manifests are
capped at102MB. Every copied file is the same byte sequence verified earlier.
Campaign and accepted references are rechecked after copying. Cancellation or
stale state fails without an inputs-ready receipt; partial workspace is retained
for diagnosis, never silently reused or removed. The receipt contains no token.

This receipt is not launch authority, a lease, a callback or a durable worker
claim. The host still must fence the reserved attempt and actual task identity
before starting its process and monitor cancellation throughout execution.
Production images should mount inputs read-only as well as use these checks.

Evidence: STEP14B_MATERIALIZATION_LOCAL.md. Real saved generation/evaluation
files passed through this adapter into actual three-seed training. Cloud version,
accepted-record and campaign ports in that replay remain explicit test doubles.
