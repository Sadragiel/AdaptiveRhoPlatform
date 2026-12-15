import json
from pathlib import Path
import pytest
from adaptive_rho.analysis.profile import validate_profile, profile_hash, series_plan


def profile():
    return json.loads((Path(__file__).resolve().parents[2] / "configs/pilot/protocol-draft-v1.json").read_text())


def contexts():
    return [{"context_id": f"c{i:03d}", "split": "train" if i % 20 < 12 else "validation" if i % 20 < 16 else "test",
             "model_mode": "edwards_convertible" if i % 2 else "weierstrass"} for i in range(40)]


def test_draft_is_bounded_and_series_covers_all_holdout_not_first_context():
    p = validate_profile(profile())
    units = series_plan(p, contexts())
    assert len(units) == 80
    assert len({u["context_id"] for u in units}) == 8
    assert len({u["unit_id"] for u in units}) == 80
    assert {u["arithmetic_mode"] for u in units} == {"native_edwards_v2", "native_jacobian_v2"}
    assert all(u["profile_hash"] == profile_hash(p) for u in units)


def test_profiles_cannot_silently_expand_or_change_semantics():
    for patch in ({"maximum_task_starts": 6}, {"maximum_field_bits": 255}, {"context_count": 10},
                  {"non_backtracking": True}, {"methods": ["refined_adaptive"]}, {"maximum_concurrent_workers": 1}):
        with pytest.raises(ValueError):
            validate_profile({**profile(), **patch})
    with pytest.raises(ValueError):
        series_plan(profile(), contexts()[:-1])


def test_local_calibration_counter_is_not_cloud_launch_authority():
    calibration = json.loads((Path(__file__).resolve().parents[2] / "configs/pilot/local-calibration-profile-v1.json").read_text())
    assert calibration["data_role"] == "calibration"
    assert validate_profile(calibration)["maximum_task_starts"] == 96
    with pytest.raises(ValueError, match="start envelope"):
        validate_profile({**profile(), "maximum_task_starts": 96})
