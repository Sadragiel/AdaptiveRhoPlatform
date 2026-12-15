"""Freeze the direct map chosen by the native kernel on bounded pilot fields.

Independent integer implementation of the documented root/scale convention;
never claims support for exhaustive conversion of cryptographic-size fields.
"""
from adaptive_rho.spectral.pipeline import sha256


def conversion_binding(context: dict, arithmetic_mode: str) -> dict | None:
    if arithmetic_mode in ("native_jacobian_v2", "affine_weierstrass"):
        return None
    if arithmetic_mode != "native_edwards_v2":
        raise ValueError("unsupported pilot arithmetic mode")
    p, a, b = (int(context[k]) for k in ("modulus", "a", "b"))
    if not 3 < p <= 8191 or not 0 <= a < p or not 0 <= b < p:
        raise ValueError("pilot direct-map exhaustive bound exceeded")
    for alpha in range(p):
        if (alpha**3+a*alpha+b) % p:
            continue
        derivative = (3*alpha*alpha+a) % p
        if not derivative:
            continue
        # C# TrySquareRoot chooses min(root,p-root).
        square_root = next((r for r in range(1, (p+1)//2) if r*r % p == derivative), None)
        if square_root is None:
            continue
        scale = pow(square_root, -1, p)
        edwards_a = (3*alpha+2*square_root) % p
        edwards_d = (3*alpha-2*square_root) % p
        version = "direct-weierstrass-edwards.1"
        values = [str(v) for v in (p, a, b, alpha, scale, edwards_a, edwards_d)]
        return {"version": version, **dict(zip(("modulus", "weierstrass_a", "weierstrass_b", "alpha", "scale", "edwards_a", "edwards_d"), values, strict=True)),
                "sha256": sha256((version+"|"+"|".join(values)).encode())}
    raise ValueError("no direct conversion; refuse disguised Edwards fallback")
