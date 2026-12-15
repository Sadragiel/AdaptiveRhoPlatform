import copy
import json
import os
from pathlib import Path
import shutil

import pytest

from adaptive_rho.pilot.dissertation_export import Sources, export
from adaptive_rho.spectral.pipeline import file_sha256


@pytest.fixture
def rehearsal(tmp_path):
    fixture = os.environ.get("PILOT_88_REHEARSAL")
    if not fixture:
        pytest.skip("PILOT_88_REHEARSAL must point to the pinned rehearsal output")
    source, index = [Path(item).resolve() for item in fixture.split(os.pathsep)]
    mirror = tmp_path / "files"
    shutil.copytree(source, mirror)
    pinned = json.loads(index.read_text(encoding="utf-8"))

    def open_sources(overrides=None):
        local = copy.deepcopy(pinned)
        for relative, content in (overrides or {}).items():
            path = mirror / relative
            path.write_text(json.dumps(content), encoding="utf-8")
            entry = next(row for row in local["files"] if row["path"] == relative)
            entry.update(bytes=path.stat().st_size, sha256=file_sha256(path))
        target = tmp_path / "sources.json"
        target.write_text(json.dumps(local), encoding="utf-8")
        return Sources(mirror, target, file_sha256(target))

    return mirror, open_sources


def test_independent_validation_rejects_wrong_context_after_rehash(rehearsal, tmp_path):
    mirror, sources = rehearsal
    shard = "execution/results/pilot-shard-0-results.json"
    rows = json.loads((mirror / shard).read_text(encoding="utf-8"))
    rows[0]["context_id"] = "other-campaign-context"
    with pytest.raises(ValueError, match="frozen series plan|frozen unit identity"):
        export(sources({shard: rows}), tmp_path / "result")


def test_duplicate_or_missing_outcome_fails_with_valid_local_hash(rehearsal, tmp_path):
    mirror, sources = rehearsal
    shard = "execution/results/pilot-shard-0-results.json"
    rows = json.loads((mirror / shard).read_text(encoding="utf-8"))
    rows[-1] = rows[0]
    with pytest.raises(ValueError, match="duplicate outcome"):
        export(sources({shard: rows}), tmp_path / "result")


def test_timeout_remains_in_comparison_and_missing_timing_remains_null(rehearsal, tmp_path):
    mirror, sources = rehearsal
    shard = "execution/results/pilot-shard-0-results.json"
    rows = json.loads((mirror / shard).read_text(encoding="utf-8"))
    outcome = next(row for row in rows if not row["unit_id"].startswith("ablation-"))
    assert outcome["status"] == "success"
    outcome.update(status="timeout", verified=False, discrete_log=None, first_verified_seconds=None,
                   setup_seconds=None, logical_steps=None, drain_after_verification_seconds=None)
    report_path = "reduction/report.json"
    stage_report = json.loads((mirror / report_path).read_text(encoding="utf-8"))
    stage_report["equation_validation"]["primary"]["independently_solved"] -= 1
    output = tmp_path / "result"
    result = export(sources({shard: rows, report_path: stage_report}), output)
    assert result["primary"] == 80
    report = json.loads((output/"report.json").read_text(encoding="utf-8"))
    counts = report["paired_solver_analysis"]["summaries"][outcome["method"]]
    assert counts["runs"] == 16 and counts["timeout"] == 1
    assert report["independent_equation_checks"]["primary"]["independently_solved"] == 79
    import csv
    records = {row["unit_id"]: row for row in csv.DictReader((output/"solver-units.csv").open(encoding="utf-8"))}
    assert records[outcome["unit_id"]]["status"] == "timeout"
    assert records[outcome["unit_id"]]["setup_seconds"] == ""
    assert records[outcome["unit_id"]]["normalized_work"] == ""

