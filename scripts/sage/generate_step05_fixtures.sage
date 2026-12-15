import json
import sys
from sage.env import SAGE_VERSION

output_path = sys.argv[1]
field = GF(101)
curve = EllipticCurve(field, [3, 17])
generator = curve(0, 44)
assert curve.cardinality() == 107
assert generator.order() == 107

def point_json(point):
    if point.is_zero():
        return None
    return {"x": str(point[0]), "y": str(point[1])}

fixture = {
    "schema_version": "1.0.0",
    "generator": "SageMath",
    "generator_version": SAGE_VERSION,
    "curve": {
        "modulus": "101",
        "a": "3",
        "b": "17",
        "full_order": "107",
        "generator": point_json(generator),
        "generator_order": "107",
        "known_targets": [
            {"scalar": str(scalar), "point": point_json(scalar * generator)}
            for scalar in [1, 7, 53, 106]
        ],
    },
}

with open(output_path, "w", encoding="utf-8", newline="\n") as output:
    json.dump(fixture, output, sort_keys=True, indent=2)
    output.write("\n")
