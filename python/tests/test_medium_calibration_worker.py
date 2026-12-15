"""Fixed-work, deadline, and provenance checks for the stage-A worker."""

import hashlib
import json
from pathlib import Path
import sys
import time

import pytest

from adaptive_rho.pilot.medium_validation import OutcomeBinding, validate_context, verify_outcome

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import run_medium_calibration as worker


@pytest.fixture(scope="module")
def frozen_path():
    return (Path(__file__).resolve().parents[2] / "artifacts" / "research-to-report" /
            "20261207-chapter4-local-v1" / "chapter4-scale-packages-qualification-v2" / "medium.json")


@pytest.mark.parametrize("unit_id", worker.PLANNED)
def test_exact_fixed_work_and_separate_search(frozen_path, monkeypatch, unit_id):
    monkeypatch.setattr(worker, "FIXED_TRANSITIONS", 24)
    monkeypatch.setattr(worker, "dp", lambda *_: True)
    monkeypatch.setattr(worker, "floyd", lambda *_: ("timeout", None, 3, 0))
    doc = worker.load_context(frozen_path, unit_id)
    result = worker.run_unit(doc, "v2-medium-a-test", time.perf_counter_ns() + 2_000_000_000)
    context = validate_context(doc)
    for key, limit, expected in [("throughput", 24, "throughput_complete"), ("search", 3, "timeout")]:
        outcome = result[key]
        raw = json.dumps(outcome, sort_keys=True, separators=(",", ":")).encode("ascii")
        binding = OutcomeBinding(outcome["campaign_id"], unit_id, worker.EXPECTED, outcome["configuration_sha256"],
                                 "test-version", "sha256:" + hashlib.sha256(raw).hexdigest(), limit)
        assert verify_outcome(context, binding, raw, "test-version") == expected
    assert result["throughput"]["transitions"] == result["metrics"]["fixed_distinguished_points"] == 24
    assert result["search"]["transitions"] == 3


def test_cutoff_before_fixed_work_never_starts_search(frozen_path, monkeypatch):
    doc = worker.load_context(frozen_path, worker.PLANNED[0])
    clock = iter([0, 0, 0, 9, 10, 11])
    monkeypatch.setattr(worker.time, "perf_counter_ns", lambda: next(clock))
    monkeypatch.setattr(worker, "floyd", lambda *_: pytest.fail("search started on incomplete fixed work"))
    result = worker.run_unit(doc, "v2-medium-a-test", 8)
    assert result["throughput"]["status"] == "timeout"
    assert result["throughput"]["transitions"] == 0
    assert result["search"] is None


def test_reject_stale_deadline_unknown_context_and_tampered_source(frozen_path, tmp_path):
    with pytest.raises(ValueError, match="reviewed stage-A cohort"):
        worker.load_context(frozen_path, "local-medium-38-12")
    doc = worker.load_context(frozen_path, worker.PLANNED[0])
    with pytest.raises(ValueError, match="deadline"):
        worker.run_unit(doc, "v2-medium-a-test", time.perf_counter_ns() - 1)
    with pytest.raises(ValueError, match="deadline"):
        worker.run_unit(doc, "v2-medium-a-test", time.perf_counter_ns() + 241_000_000_000)
    bad = tmp_path / "medium.json"
    bad.write_bytes(frozen_path.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="SHA-256"):
        worker.load_context(bad, worker.PLANNED[0])
