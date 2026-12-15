# ADR0062: v2 scientific input verification

Local implementation2026-09-12, no deployment/launch authority.

A versioned stage manifest binds stage, experiment/config, producing image,
complete ordered ancestry and exact-version file references. Files use stage-
scoped content-addressed keys. Validate every file's size/hash, required outputs,
portable safe names and bounded input size. The current local-v2 profile caps
combined inputs at100MB and each manifest at256KiB; larger/chunked profiles need
explicit versioned implementation rather than silent truncation.

Before returning a point-in-time input proof, compare dependencies with accepted
completion records, verify all bytes, reread accepted references and recheck
campaign revision/digest/cancellation/deadline. Never expose callback tokens in
the proof. Corrupt/missing/changed inputs fail closed.

This does not establish mathematical correctness from hashes. Scientific
producer validation and a trusted durable completion writer must precede the
accepted-record port. The proof is not a lease, callback binding or RunTask
authority: a future host must fence it in the reservation/dispatch transaction.
No deployed route uses this module yet. Old v1 contracts remain unchanged.
