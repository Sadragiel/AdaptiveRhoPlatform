# ADR 0008: Data formats and schema evolution

- Status: Accepted
- Date: 2026-09-05

## Decision

JSON is the interoperable control/manifest format and uses JSON Schema
2020-12. Large tabular datasets use Parquet with an accompanying JSON artifact
manifest. Binary models use ONNX plus a manifest. Integers whose precision may
exceed interoperable JSON numbers are decimal strings.

Readers reject unknown major schema versions and preserve provenance.
Migration is explicit, deterministic, tested, and never overwrites source
artifacts.
