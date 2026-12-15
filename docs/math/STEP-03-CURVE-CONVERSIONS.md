# Step 03 curve-model conversions

## Direct admissibility

Let the source curve over an odd prime field be

`W: y^2 = x^3 + a*x + b`.

The implemented same-field conversion requires a root `alpha` of
`alpha^3 + a*alpha + b = 0` and a nonzero square
`c = 3*alpha^2 + a`. Choose `gamma` with `gamma^2 = c` and set
`s = gamma^-1`. Then

`u = s*(x-alpha), v = s*y, A = 3*alpha*s, B = s`

maps `W` to

`M: B*v^2 = u^3 + A*u^2 + u`.

The inverse is `x = u/s + alpha`, `y = v/s`. The root and square-root
choice are retained, so regeneration does not silently select a different
isomorphism.

The Montgomery curve maps to

`E: ae*x^2 + y^2 = 1 + de*x^2*y^2`,

where `ae = (A+2)/B` and `de = (A-2)/B`. For generic affine points,

`x = u/v, y = (u-1)/(u+1)`

and the inverse is

`u = (1+y)/(1-y), v = u/x`.

The identities map to each other. Montgomery `(0,0)` maps specially to
Edwards `(0,-1)`. A nonzero Montgomery point with `v=0`, or a point with
`u=-1`, is reported as affine-exceptional. No division-by-zero fallback is
invented.

## Result states and experiment policy

- `DirectBirational`: all direct conditions passed and a conversion object is
  available.
- `QuadraticTwistRequired`: represented in the planning contract for a future
  explicitly proven twist path. The current same-context analyzer never
  silently selects it because a twist changes the logical curve/group.
- `IsogenyRequired`: the known curve order is divisible by four but no direct
  model was found; a reviewed explicit isogeny is required.
- `UnsupportedForExperiment`: conversion evidence is missing, characteristic
  3 is outside this implementation, a large curve lacks a two-torsion-root
  hint, or no accepted same-context path exists.

Every non-direct result keeps the Weierstrass representation. Isogenies and
twists are classifications in Step 03, not implemented substitutes.

## Coverage and reproducibility

The controlled generator samples `alpha` and a nonzero `gamma`, derives
`a = gamma^2 - 3*alpha^2` and `b = -alpha^3-a*alpha`, rejects singular cases,
and then reruns the normal admissibility checks. Sixty-four deterministic
contexts across GF(17), GF(29), GF(101), and GF(65537) are tested.

The SageMath fixture contains direct cases over GF(17), GF(29), and GF(101),
with prime-order generators, targets `Q=3P`, fixed increments, negative/zero/
positive scalar multiples, identity, and rational two-torsion. The C# tests
also use 128 deterministic randomized scalars per case.

An exhaustive SageMath census over GF(5), GF(7), GF(11), GF(13), GF(17), and
GF(19) covers 942 nonsingular short-Weierstrass coefficient pairs: 332 direct
birational cases, 22 cases requiring an isogeny under the recorded policy, and
588 unsupported cases. These small-field proportions are verification
coverage, not an extrapolated probability claim for cryptographic fields.

## References

- Bernstein, Birkner, Joye, Lange, and Peters, *Twisted Edwards Curves*,
  https://eprint.iacr.org/2008/013.pdf
- RFC 7748, birational Montgomery/(twisted) Edwards maps,
  https://datatracker.ietf.org/doc/html/rfc7748
- SageMath `montgomery_model` documentation and morphism behavior,
  https://doc.sagemath.org/html/en/reference/arithmetic_curves/sage/schemes/elliptic_curves/ell_generic.html

## Limitations

- Models and maps are affine correctness references, not optimized or
  constant-time arithmetic.
- Edwards affine addition explicitly fails when a denominator vanishes;
  extended-projective formulas belong to Step 04.
- Automatic two-torsion root search is bounded to 100000 field elements.
  Large named curves must supply a verified root hint.
- Characteristic 3 is explicitly unsupported by this conversion layer.
- No isogeny or quadratic-twist DLP transfer is implemented in this step.
