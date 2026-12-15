# Step 04 optimized arithmetic

## Representations

The short-Weierstrass implementation uses Jacobian coordinates `(X:Y:Z)` with
`x=X/Z^2`, `y=Y/Z^3`, and identity `Z=0`. The twisted-Edwards implementation
uses extended coordinates `(X:Y:Z:T)` with `x=X/Z`, `y=Y/Z`, `XY=ZT`, and
identity `(0:1:1:0)`.

Affine-to-Jacobian conversion uses `Z=1` and no inversion. A finite Jacobian
point returns to affine with one inversion of `Z`, two squares/multiplies to
form its powers, and two coordinate multiplications. Affine-to-extended sets
`Z=1,T=xy` with no inversion; extended-to-affine uses one inversion of `Z`
and two coordinate multiplications. Identity conversions require no inverse.

The fixed-increment APIs bind precomputation to one arithmetic context. A
Jacobian increment stores affine `x,y`. An Edwards increment stores `x`, `y`,
`x+y`, `dxy`, and `ax`. Cross-context use is rejected.

## Counted formulas

`M`, `S`, `A`, `I`, and `L` denote field multiplications, field squares,
additions/subtractions, inversions, and explicit coordinate/precomputation
loads. Loads are a source-level proxy, not hardware cache counters.

| Formula | M | S | A | I | L |
|---|---:|---:|---:|---:|---:|
| Jacobian mixed addition, ordinary branch | 7 | 4 | 14 | 0 | 5 |
| Jacobian doubling, ordinary branch | 3 | 7 | 15 | 0 | 3 |
| Extended Edwards general addition | 11 | 0 | 7 | 0 | 8 |
| Extended Edwards mixed addition | 9 | 0 | 6 | 0 | 9 |
| Extended Edwards doubling | 5 | 4 | 7 | 0 | 4 |

Exceptional identity/equal/inverse branches can have lower counts. These
counts are locked by tests for representative ordinary branches. Scalar
multiplication is binary double-and-add and therefore data-dependent; its
aggregate counts depend on scalar bit length and Hamming weight.

## Field backends

`canonical-biginteger` stores the canonical residue in `[0,p)`. The
`montgomery-biginteger` backend uses `R=2^k`, where `k` is rounded up to a
64-bit boundary, stores `xR mod p`, and applies REDC with
`m=(t*(-p^-1 mod R)) mod R` and `(t+mp)/R`. Values carry backend ownership, so
representations cannot be mixed accidentally.

Montgomery correctness is verified against canonical arithmetic at 31, 61,
127, and 255 bits. It remains experimental because BigInteger REDC allocated
more and was slower for multiplication, squaring, and inversion throughout
the recorded benchmark. No fixed-width limb implementation is claimed.

## Boundaries and limitations

- Projective operations are variable-time research code, not a constant-time
  cryptographic implementation.
- The Edwards default applies only after Step 03 direct-conversion
  admissibility succeeds; other contexts retain the Jacobian fallback.
- Affine conversions belong outside the repeated walk step.
- Timings are local evidence for the recorded machine/runtime, not universal
  performance claims.
