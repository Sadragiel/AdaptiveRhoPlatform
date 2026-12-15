# ADR0076: fresh generation through the monitored scientific chain

Add a separate C# CLI generate-worker config --workspace root entry, preserving
historical CLI modes. It uses a fixed 10-context/40-candidate/r8/9..11-bit mixed
smoke envelope, no solution discovery, absent-output check and exclusive start
marker. The host pins generator DLL SHA256, strips credentials, and applies the
same abort/deadline process runner before independent Python math validation.
An immutable image must ultimately bind all dependencies; a DLL hash alone is
not a complete production image attestation.

Generation now shares bootstrap/claim/monitor/publication composition with the
three Python stages. The local harness computes all first four stages anew.
A local-only generation-transfer file retains the object-store double across
DB restart; accepted references and materializer hash checks remain authoritative.
This file is test infrastructure, not production S3 persistence or credentials.

Remaining execution/reduction and live AWS acceptance are not implied. The old
fixture is still audited as a baseline, but none of its first-four-stage outputs
are accepted as substitutes in the fresh path. Selection context settings use
the fixed seed/source baseline ordering, not performance-based tuning.
