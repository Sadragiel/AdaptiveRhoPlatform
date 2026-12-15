# ADR 0020: versioned portable experiment output

Status: accepted for local execution, 2026-09-09.

An actual Windows/Linux worker comparison found equal mathematical results
but differing JSON byte hashes due to CRLF/LF formatting. Preserve legacy
step10.1 serializer bytes and default settings. Introduce opt-in runner version
step14a.1, normalizing serialized formatting to LF in UTF-8 before output hashes
and writes. Never normalize previously stored artifacts in place.

This is deterministic formatting for fixed serializer/property order, not a
general canonical sorted-key JSON standard. Escaped newlines inside strings
remain intact. Runtime metrics are formatted consistently but remain variable
and are excluded from deterministic result/manifest hashes as before.

Evidence: four regression tests and strict Windows/Linux container manifest
parity in docs/verification/STEP-14A.md. The scientific algorithm is unchanged.
