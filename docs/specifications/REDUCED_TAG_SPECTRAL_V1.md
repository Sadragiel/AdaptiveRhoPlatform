# Reduced tag-transition spectral quantity, version 1.0.0

This specification defines a reduced diagnostic of an r-adding walk. It does
not define, approximate, or claim to be the full point-state transition matrix.

For subgroup states `X` and tag function `h(X) in {0,...,r-1}`, the walk uses
increment `M_i` when `h(X)=i`. Let `S` be the set of tags having nonzero source
mass. The reduced transition matrix is

`T[i,j] = Pr(h(X + M_i)=j | h(X)=i)`, for `i,j in S`,

where exact mode uses uniform `X` over every subgroup state. Rows and columns
are ordered by ascending original tag. Empty tags are excluded and recorded;
they are never silently filled with artificial transitions.

The exact reduced spectral gap is

`exact_spectral_gap = 1 - max{|lambda| : lambda is an eigenvalue of T other
than the stationary eigenvalue nearest 1}`.

Eigenvalues are computed on the generally non-symmetric matrix. Numerical
validity requires finite entries, nonnegative probabilities within tolerance,
rows summing to one, and a leading eigenvalue magnitude within tolerance of
one. Degenerate one-state reductions have gap 1 by definition.

Sampled mode uses deterministic, shared scalar samples for every candidate in
the same `(context,r,fidelity,repeat)` comparison group. Its fields are named
`sampled_*`; exact fields are named `exact_*`. Future neural estimates must use
`predicted_*` fields. These names are not interchangeable.

Reported diagnostics are: leading eigenvalue magnitudes, gap, source-row
imbalance, normalized mean row entropy, uniform-row-average return
probabilities after one, two, and three reduced steps, active/empty tags,
sample count, repeats, seed, standard deviation, and 95% normal confidence
half-width. Sampling error is measured only where an exact label exists.

Evaluator version `step07.1` requires the explicitly configured
`sha256_point_mod_r` tag function and identity tag-to-increment mapping used by
the Step 06 candidate export. Other mappings must introduce a new reviewed
evaluator version; they are not inferred from candidate rows.

Matrix-required quantities are the eigenvalues/gap, row entropy, row
imbalance, and reduced short-return probabilities. Pre-spectral features such
as `r`, family, coefficient summaries, duplicate/inverse checks, field bits,
subgroup bits, and conversion mode require no transition matrix.

Exact construction is refused when `subgroup_order > exact_max_subgroup_order`
or when the configured matrix dimension exceeds 64. Refusal and numerical
failure are serialized as explicit result records.
