"""Bounded independent pilot outcome validation, with no trust in worker booleans."""
from __future__ import annotations

import json
from pathlib import Path

from adaptive_rho.pilot.materialize import checked_file
from adaptive_rho.spectral.evaluator import multiply
from adaptive_rho.pilot.conversion import conversion_binding


def verify_outcomes(project: Path, series: Path, rows: list[dict]) -> dict:
    project, series = project.resolve(strict=True), series.resolve(strict=True)
    if project/"artifacts" not in series.parents:
        raise ValueError("series outside artifact boundary")
    plan = json.loads((series/"series-plan.json").read_text())
    if not 1 <= len(plan) <= 240 or len(rows) != len(plan):
        raise ValueError("bounded complete unit inventory required")
    indexed = {r["unit_id"]: r for r in rows}
    if len(indexed) != len(rows) or set(indexed) != {u["unit_id"] for u in plan}:
        raise ValueError("duplicate or missing outcome")
    solved = 0
    for unit in plan:
        row = indexed[unit["unit_id"]]
        if any(row.get(k) != unit[k] for k in ("context_id", "r", "paired_seed", "method", "data_role", "lineage")):
            raise ValueError("outcome and frozen unit identity differ")
        settings = json.loads(checked_file(series, unit["settings_path"], unit["settings_sha256"]).read_text())
        context = json.loads(checked_file(project, settings["context_path"], unit["lineage"]["context_sha256"]).read_text())
        policy = json.loads(checked_file(project, settings["selected_policy_path"], unit["lineage"]["native_policy_sha256"]).read_text())
        if policy.get("schema_version") == "pilot-policy.2":
            conversion = conversion_binding(context, policy["walk_configuration"]["arithmetic_mode"])
            if (policy.get("conversion") != conversion or row.get("conversion") != conversion or
                    policy.get("conversion_sha256") != (None if conversion is None else conversion["sha256"])):
                raise ValueError("independent executed conversion verification failed")
        def integer(value, maximum):
            if not isinstance(value, str) or not value.isascii() or not value.isdigit() or str(int(value)) != value or len(value) > 5:
                raise ValueError("noncanonical bounded integer")
            number = int(value)
            if number > maximum:
                raise ValueError("integer exceeds pilot envelope")
            return number
        p, q = integer(context["modulus"], 8191), integer(context["subgroup_order"], 8191)
        prime = lambda n: n >= 2 and all(n % d for d in range(2, int(n**.5)+1))
        if not prime(p) or p <= 3 or not prime(q):
            raise ValueError("prime bounded context required")
        a, b = integer(context["a"], p-1), integer(context["b"], p-1)
        if (4*a**3+27*b**2) % p == 0:
            raise ValueError("singular curve")
        def point(name):
            document = context[name]
            x, y = integer(document["x"], p-1), integer(document["y"], p-1)
            if (y*y-x*x*x-a*x-b) % p or multiply((x, y), q, p, a) is not None:
                raise ValueError("point outside declared subgroup")
            return x, y
        generator, target = point("generator"), point("target")
        if row["status"] == "success":
            k = integer(row.get("discrete_log"), q-1)
            if row.get("verified") is not True or multiply(generator, k, p, a) != target:
                raise ValueError("independent kG=Q verification failed")
            solved += 1
        elif row["status"] not in ("timeout", "work_limit", "error") or row.get("verified") is not False:
            raise ValueError("invalid unsolved outcome")
    return {"schema_version": "pilot-equation-validation.1", "units": len(plan), "independently_solved": solved,
            "validation_scalar_used": False, "method": "bounded_python_affine_equation"}
