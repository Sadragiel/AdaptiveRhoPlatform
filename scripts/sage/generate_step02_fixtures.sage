from sage.all import EllipticCurve, GF, Integer
from sage.env import SAGE_VERSION
import json
import sys


def number(value):
    return str(Integer(value))


def point(value):
    if value.is_zero():
        return None
    return {"x": number(value[0]), "y": number(value[1])}


field_inputs = [
    (5, -7, 13, 11),
    (17, 16, -4, 19),
    (101, 37, 88, 123),
    (65537, 123456789, -987654321, 65535),
]

field_cases = []
for modulus, raw_a, raw_b, exponent in field_inputs:
    field = GF(modulus)
    a = field(raw_a)
    b = field(raw_b)
    field_cases.append({
        "modulus": number(modulus),
        "raw_a": number(raw_a),
        "raw_b": number(raw_b),
        "a": number(a),
        "b": number(b),
        "add": number(a + b),
        "subtract": number(a - b),
        "negate_a": number(-a),
        "multiply": number(a * b),
        "square_a": number(a * a),
        "inverse_a": number(a**-1),
        "exponent": number(exponent),
        "pow_a": number(a**exponent),
    })

curve_inputs = [
    (5, 1, 0, (0, 0), None),
    (17, 2, 2, (5, 1), (6, 3)),
    (101, 2, 3, (3, 6), None),
]

curve_cases = []
for modulus, a, b, p_coordinates, q_coordinates in curve_inputs:
    curve = EllipticCurve(GF(modulus), [a, b])
    p = curve(*p_coordinates)
    q = curve(*q_coordinates) if q_coordinates else 2 * p
    curve_cases.append({
        "modulus": number(modulus),
        "a": number(a),
        "b": number(b),
        "full_order": number(curve.cardinality()),
        "p": point(p),
        "q": point(q),
        "p_order": number(p.order()),
        "add": point(p + q),
        "double_p": point(2 * p),
        "negate_p": point(-p),
        "scalar_results": [
            {"scalar": number(scalar), "point": point(scalar * p)}
            for scalar in [-3, -1, 0, 1, 2, 3, 19]
        ],
    })

fixture = {
    "schema_version": "1.0.0",
    "generator": "SageMath",
    "generator_version": SAGE_VERSION,
    "field_cases": field_cases,
    "curve_cases": curve_cases,
}

with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as output:
    json.dump(fixture, output, indent=2, sort_keys=True)
    output.write("\n")
