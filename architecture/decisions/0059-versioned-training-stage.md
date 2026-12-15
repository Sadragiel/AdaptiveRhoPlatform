# ADR 0059: separate training stage in cloud contract v2

Accepted by user 2026-09-12 for local implementation; not deployed.

Add a separate v2 contract with ordered generation, evaluation, training,
selection, execution and reduction stages. Preserve the v1 five-class protocol,
resource definitions, artifact namespace and existing messages unchanged.
V2 uses jobs/v2 and pins complete ordered ancestry by exact object version/hash.
Training must produce a model manifest including normalization, grouped split,
multi-seed settings, model export and dependency identities. Selection consumes
that manifest; spectral labels alone are not a trained model.

The first implementation rejects cross-run reuse. A future reuse path must
explicitly validate compatible model/split/config identities; no implicit skip.
Envelope/hash validation does not establish scientific validity: actual handlers
must verify manifest schemas, split separation and mathematical outputs.

No runtime, queues or roles switch automatically to v2. Scientific adapters,
local real end-to-end/restart tests and reviewed IaC are still required before
any separately approved deployment. No budget/start/concurrency limits change.
