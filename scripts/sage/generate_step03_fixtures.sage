from sage.all import EllipticCurve, GF, Integer, is_prime
from sage.env import SAGE_VERSION
import json
import sys


def number(value):
    return str(Integer(value))


def affine(point):
    if point.is_zero():
        return None
    return {"x": number(point[0]), "y": number(point[1])}


def mapped_coordinates(field, alpha, scale, point):
    if point.is_zero():
        return {"montgomery": None, "edwards": {"x": "0", "y": "1"}}
    u = scale * (point[0] - alpha)
    v = scale * point[1]
    if u == 0 and v == 0:
        edwards = {"x": "0", "y": number(-field(1))}
    elif v == 0 or u + 1 == 0:
        edwards = None
    else:
        edwards = {"x": number(u / v), "y": number((u - 1) / (u + 1))}
    return {
        "montgomery": {"u": number(u), "v": number(v)},
        "edwards": edwards,
    }


def find_case(modulus):
    field = GF(modulus)
    for raw_alpha in range(modulus):
        alpha = field(raw_alpha)
        for raw_root in range(1, modulus):
            root = field(raw_root)
            a = root**2 - 3 * alpha**2
            b = -alpha**3 - a * alpha
            try:
                curve = EllipticCurve(field, [a, b])
            except ArithmeticError:
                continue
            scale = 1 / root
            montgomery_a = 3 * alpha * scale
            montgomery_b = scale
            if montgomery_a**2 == 4:
                continue
            edwards_a = (montgomery_a + 2) / montgomery_b
            edwards_d = (montgomery_a - 2) / montgomery_b
            if edwards_a == 0 or edwards_d == 0 or edwards_a == edwards_d:
                continue
            # Complete affine addition: a square and d a nonsquare.
            if not edwards_a.is_square() or edwards_d.is_square():
                continue
            for point in curve.points():
                order = point.order()
                if point.is_zero() or order < 5 or not is_prime(order):
                    continue
                mapped = [mapped_coordinates(field, alpha, scale, k * point) for k in range(-9, 10)]
                if any(item["edwards"] is None for item in mapped):
                    continue
                target_scalar = Integer(3)
                target = target_scalar * point
                increment_scalars = [Integer(1), Integer(2), Integer(4)]
                return {
                    "modulus": number(modulus),
                    "weierstrass_a": number(a),
                    "weierstrass_b": number(b),
                    "full_order": number(curve.cardinality()),
                    "alpha": number(alpha),
                    "scale": number(scale),
                    "montgomery_a": number(montgomery_a),
                    "montgomery_b": number(montgomery_b),
                    "edwards_a": number(edwards_a),
                    "edwards_d": number(edwards_d),
                    "generator_order": number(order),
                    "generator": affine(point),
                    "target_scalar": number(target_scalar),
                    "target": affine(target),
                    "generator_maps": mapped_coordinates(field, alpha, scale, point),
                    "target_maps": mapped_coordinates(field, alpha, scale, target),
                    "sum_maps": mapped_coordinates(field, alpha, scale, point + target),
                    "scalar_maps": [
                        {"scalar": number(k), **mapped_coordinates(field, alpha, scale, k * point)}
                        for k in range(-9, 10)
                    ],
                    "increments": [
                        {"scalar": number(k), "weierstrass": affine(k * point),
                         **mapped_coordinates(field, alpha, scale, k * point)}
                        for k in increment_scalars
                    ],
                    "two_torsion": {
                        "weierstrass": affine(curve(alpha, 0)),
                        **mapped_coordinates(field, alpha, scale, curve(alpha, 0)),
                    },
                }
    raise RuntimeError(f"No controlled directly convertible case found for GF({modulus})")


def conversion_coverage(moduli):
    result = []
    for modulus in moduli:
        field = GF(modulus)
        counts = {"direct_birational": 0, "isogeny_required": 0,
                  "unsupported_for_experiment": 0}
        nonsingular = 0
        for raw_a in range(modulus):
            for raw_b in range(modulus):
                a = field(raw_a)
                b = field(raw_b)
                try:
                    curve = EllipticCurve(field, [a, b])
                except ArithmeticError:
                    continue
                nonsingular += 1
                direct = False
                for alpha in field:
                    if alpha**3 + a * alpha + b == 0:
                        derivative = 3 * alpha**2 + a
                        if derivative != 0 and derivative.is_square():
                            direct = True
                            break
                if direct:
                    counts["direct_birational"] += 1
                elif curve.cardinality() % 4 == 0:
                    counts["isogeny_required"] += 1
                else:
                    counts["unsupported_for_experiment"] += 1
        result.append({
            "modulus": number(modulus),
            "nonsingular": int(nonsingular),
            "direct_birational": int(counts["direct_birational"]),
            "isogeny_required": int(counts["isogeny_required"]),
            "unsupported_for_experiment": int(counts["unsupported_for_experiment"]),
        })
    return result


fixture = {
    "schema_version": "1.0.0",
    "generator": "SageMath",
    "generator_version": SAGE_VERSION,
    "cases": [find_case(p) for p in [17, 29, 101]],
    "coverage": conversion_coverage([5, 7, 11, 13, 17, 19]),
}

with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as output:
    json.dump(fixture, output, indent=2, sort_keys=True)
    output.write("\n")
