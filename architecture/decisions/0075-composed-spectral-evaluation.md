# ADR0075: portable spectral evaluation in the monitored pipeline

Use the real spectral evaluator with explicit workspace, fixed materialized
generation/evaluation paths and the reviewed small envelope: at most 10 contexts,
40 candidates, r=8, 9..11-bit fields, subgroup order <=4096, samples64/128,
two repeats and top_k1. Hash and mathematically validate source candidates
before computation. Refuse existing output and persist an exclusive attempt
marker before starting; do not invoke the evaluator's resume on a new worker.

After computation verify completeness, dataset joins/splits and immutable input
hashes; write a versioned evaluation receipt. The shared Python host validates
receipt identity/settings/manifest and publishes under the existing monitor.
Trusted result acceptance remains separate after STOPPED evidence.

The real-training local harness now restarts DB after generation, then actually
executes evaluation, training and selection using each newly accepted ancestor.
Generation still replays the immutable audited fixture. This does not demonstrate
cloud execution, fresh generation, solver execution or dissertation outcomes.
