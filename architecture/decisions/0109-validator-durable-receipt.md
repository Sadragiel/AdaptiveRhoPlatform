# 0109: persist verified validator receipt before stage acceptance

2026-09-14. Local only; no AWS operations.

Pinned invocation returns hashes of full payload, inner request, exact response,
function ARN/code/version only after response verification and state recheck.
Finalizer requires saveValidatorReceipt before returning to stage acceptance;
uncertain receipt writes block commit/callback. Ledger conditionally transitions
the matching UNKNOWN claim to VERIFIED, binding grant/payload/code/function and
requiring no prior receipt. No retry or new invocation is authorized.

Read-only inspect verifies stored receipt hash and claim identity, returning
VERIFIED_RECEIPT without retry authority. This records evidence, not scientific
stage acceptance or billed cost. Full crash-resume acceptance still must recheck
the accepted ancestry, exact request/snapshot and normal store transaction fence;
that resume composition is not implemented by this increment. Lost response
before receipt persistence remains UNKNOWN and cannot be assumed successful.

Build PASS;22focused invocation/finalizer/ledger tests PASS, exit0. Includes
uncertain receipt write, conditional persistence/read and corruption rejection.
SDK store is explicitly a test double. Remaining production host/rates/scope
packaging and cloud gates unchanged. Step14B IN_PROGRESS.
