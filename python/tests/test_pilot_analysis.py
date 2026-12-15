import pytest
from adaptive_rho.analysis.pilot import analyze


def rows():
    return [{"data_role": "pilot_holdout", "context_id": f"c{c}", "r": 8, "paired_seed": s, "method": m,
             "status": "success", "verified": True, "first_verified_seconds": 2 if m == "static" else 1,
             "deadline_seconds": 5, "wall_seconds": 3, "workload_hash": f"w{c}-{s}", "lineage": {"fixture": True}}
            for c in range(4) for s in range(2) for m in ("static", "adaptive")]


def test_context_not_seed_is_independence_unit_and_reproducible():
    result = analyze(rows(), baseline="static")
    assert result == analyze(rows(), baseline="static")
    comparison = result["comparisons"][0]
    assert comparison["contexts"] == 4
    assert comparison["mean_paired_context_delta_seconds"] == -1
    assert result["summaries"]["adaptive"]["runs"] == 8


def test_censored_and_errors_remain_in_analysis():
    data = rows()
    data[1].update(status="timeout", verified=False, first_verified_seconds=None, wall_seconds=5)
    data[3].update(status="error", verified=False, first_verified_seconds=None, wall_seconds=.2)
    result = analyze(data, baseline="static")
    assert result["summaries"]["adaptive"]["timeout"] == 1
    assert result["summaries"]["adaptive"]["error"] == 1
    assert result["summaries"]["adaptive"]["runs"] == 8


def test_work_exhaustion_is_not_a_timeout_or_discarded_success():
    data = rows()
    data[1].update(status="work_limit", verified=False, first_verified_seconds=None, wall_seconds=.4)
    summary = analyze(data, baseline="static")["summaries"]["adaptive"]
    assert summary["work_limit"] == 1
    assert summary["timeout"] == summary["error"] == 0
    assert summary["success"] == 7
    assert summary["context_weighted_capped_seconds"] == 1.5


def test_missing_duplicate_mismatched_or_contaminated_data_refused():
    with pytest.raises(ValueError, match="missing pair"):
        analyze(rows()[:-1], baseline="static")
    with pytest.raises(ValueError, match="duplicate"):
        analyze(rows()+rows()[:1], baseline="static")
    data = rows(); data[0]["workload_hash"] = "different"
    with pytest.raises(ValueError, match="share workload"):
        analyze(data, baseline="static")


def test_frozen_series_detects_a_whole_missing_pair_and_roles_stay_separate():
    planned = rows()
    with pytest.raises(ValueError, match="frozen series"):
        analyze(planned[2:], baseline="static", expected_units=planned)
    calibration = [{**r, "data_role": "calibration"} for r in planned]
    assert analyze(calibration, baseline="static", data_role="calibration")["data_role"] == "calibration"
    with pytest.raises(ValueError, match="cannot enter"):
        analyze(calibration, baseline="static")
    data = rows(); data[0]["data_role"] = "calibration"
    with pytest.raises(ValueError, match="cannot enter"):
        analyze(data, baseline="static")
