# ADR 0005: Versioned configuration and hash identity

- Status: Accepted
- Date: 2026-09-05

## Decision

All boundary documents carry `schema_version`. A walk configuration is
canonicalized according to the versioned schema and identified as
`sha256:<64 lowercase hex digits>`. The hash excludes transport metadata but
includes every value that changes the iteration function.

Schema evolution is additive within a major version. Breaking semantic changes
create a new schema directory and migration. IDs are lowercase canonical
strings of at most 128 characters.
