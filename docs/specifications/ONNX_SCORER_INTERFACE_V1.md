# Unified candidate scorer ONNX interface, version 1.0.0

The accepted scorer is one permutation-invariant DeepSets model. It scores
mathematically validated candidates; it does not generate coefficients.

Inputs are float32 tensors:

- `steps`: `[batch, 64, 4]`, containing normalized-domain raw values in the
  order `alpha/q`, `beta/q`, `x/p`, `y/p`;
- `mask`: `[batch, 64]`, with one for active increments and zero for padding;
- `context`: `[batch, 8]`, containing field/subgroup bit ratios, one-hot
  `r`, candidate family, and Edwards-convertibility.

Output `score` has shape `[batch]` and estimates the exact reduced spectral
gap. Larger scores are preferred. Input normalization is embedded in the ONNX
graph. Reordering active step rows must not change the score beyond the parity
tolerance.

The interface is intentionally cheap-only. It excludes the hidden validation
scalar and every `exact_*`, `sampled_*`, and `predicted_*` transition feature.
The JSON parity fixture stores C#-readable tensor shapes, values, expected
scores, model hash, feature order, and tolerance. Step 09 must refuse models or
fixtures whose hashes or interface version do not match.
