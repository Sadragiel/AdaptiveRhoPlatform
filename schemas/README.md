# Versioned interchange contracts

Version 1 uses JSON Schema draft 2020-12. Control documents and manifests use
JSON; precision-sensitive integers are decimal strings. Generated tabular data
will use Parquet with an artifact manifest.

Breaking semantic changes require a new version directory. Examples are test
fixtures, not experimental evidence.

The additive `v14b/epoch-work-plan.schema.json` contract uses schema identifier
`14B.work-plan.1`; it does not reinterpret `v1` or deployed v14A artifacts.
See ADR0027 for canonical wire bytes and hash/profile checks beyond structural
schema validation. Its pretty-printed example and frozen expected digest under
`examples/v14b` are consumed by C#, TypeScript and Python validation tests.
