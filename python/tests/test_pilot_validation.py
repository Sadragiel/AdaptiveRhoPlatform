import json
from pathlib import Path

import pytest

from adaptive_rho.pilot.validation import verify_outcomes
from adaptive_rho.spectral.pipeline import canonical_bytes, sha256
from adaptive_rho.pilot.conversion import conversion_binding


def fixture(tmp_path):
    series = tmp_path/"artifacts/series"
    series.mkdir(parents=True)
    def write(name, value):
        data = canonical_bytes(value)
        (series/name).write_bytes(data)
        return sha256(data)
    context = {"modulus": "433", "a": "86", "b": "217", "subgroup_order": "59",
               "generator": {"x": "180", "y": "42"}, "target": {"x": "429", "y": "101"},
               "validation_scalar": "wrong-on-purpose"}
    context_hash = write("context.json", context)
    policy_hash = write("policy.json", {"fixture": True})
    settings_hash = write("settings.json", {"context_path": "artifacts/series/context.json",
                                          "selected_policy_path": "artifacts/series/policy.json"})
    unit = {"unit_id": "unit", "context_id": "context", "r": 8, "paired_seed": 17,
            "method": "random_static", "data_role": "calibration", "settings_path": "settings.json",
            "settings_sha256": settings_hash,
            "lineage": {"context_sha256": context_hash, "native_policy_sha256": policy_hash}}
    write("series-plan.json", [unit])
    row = {**unit, "status": "success", "verified": True, "discrete_log": "23"}
    return series, row


def test_independent_equation_ignores_known_scalar_and_rejects_worker_claim(tmp_path):
    series, row = fixture(tmp_path)
    assert verify_outcomes(tmp_path, series, [row])["independently_solved"] == 1
    with pytest.raises(ValueError, match="kG=Q"):
        verify_outcomes(tmp_path, series, [{**row, "discrete_log": "24"}])


def test_unit_and_source_corruption_rejected(tmp_path):
    series, row = fixture(tmp_path)
    with pytest.raises(ValueError, match="identity"):
        verify_outcomes(tmp_path, series, [{**row, "paired_seed": 18}])
    (series/"context.json").write_text("{}")
    with pytest.raises(ValueError, match="integrity"):
        verify_outcomes(tmp_path, series, [row])


def test_unsolved_bounded_result_is_retained(tmp_path):
    series, row = fixture(tmp_path)
    result = verify_outcomes(tmp_path, series, [{**row, "status": "work_limit", "verified": False, "discrete_log": None}])
    assert result["units"] == 1 and result["independently_solved"] == 0


def test_frozen_conversion_is_independently_checked_even_with_correct_logarithm(tmp_path):
    series, row = fixture(tmp_path)
    conversion = conversion_binding(json.loads((series/"context.json").read_text()), "native_edwards_v2")
    policy = {"schema_version": "pilot-policy.2", "walk_configuration": {"arithmetic_mode": "native_edwards_v2"},
              "conversion": conversion, "conversion_sha256": conversion["sha256"]}
    data = canonical_bytes(policy)
    (series/"policy.json").write_bytes(data)
    row["lineage"]["native_policy_sha256"] = sha256(data)
    plan = json.loads((series/"series-plan.json").read_text())
    plan[0]["lineage"] = row["lineage"]
    (series/"series-plan.json").write_bytes(canonical_bytes(plan))
    row["conversion"] = conversion
    assert verify_outcomes(tmp_path, series, [row])["independently_solved"] == 1
    with pytest.raises(ValueError, match="conversion"):
        verify_outcomes(tmp_path, series, [{**row, "conversion": {**conversion, "scale": "0"}}])
