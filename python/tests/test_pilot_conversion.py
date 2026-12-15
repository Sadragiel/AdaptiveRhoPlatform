import pytest
from adaptive_rho.pilot.conversion import conversion_binding


def test_map_parameters_recover_montgomery_edwards_relations():
    context = {"modulus": "433", "a": "86", "b": "217"}
    receipt = conversion_binding(context, "native_edwards_v2")
    p, a, b, alpha, scale, ea, ed = (int(receipt[k]) for k in
        ("modulus", "weierstrass_a", "weierstrass_b", "alpha", "scale", "edwards_a", "edwards_d"))
    assert (alpha**3+a*alpha+b) % p == 0
    assert (3*alpha*alpha+a)*scale*scale % p == 1
    assert (ea+ed) % p == 6*alpha % p
    assert (ea-ed)*scale % p == 4
    assert receipt == conversion_binding(context, "native_edwards_v2")
    assert conversion_binding(context, "native_jacobian_v2") is None
    assert conversion_binding(context, "affine_weierstrass") is None


def test_no_unbounded_search_or_silent_fallback():
    with pytest.raises(ValueError, match="bound"):
        conversion_binding({"modulus": str(2**255-19), "a": "1", "b": "2"}, "native_edwards_v2")
    with pytest.raises(ValueError, match="conversion"):
        conversion_binding({"modulus": "5", "a": "1", "b": "1"}, "native_edwards_v2")
