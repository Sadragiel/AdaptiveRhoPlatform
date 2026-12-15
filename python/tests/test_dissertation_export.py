"""Focused checks for the exporter's independent source integrity boundary."""
import json
from pathlib import Path

import pytest

from adaptive_rho.pilot.dissertation_export import Sources, STAGES, _scalar_number, _unique
from adaptive_rho.spectral.pipeline import file_sha256


def source_inventory(root: Path, kind="local_rehearsal", version=None):
    paths = []
    for stage in STAGES:
        directory = root / stage
        directory.mkdir()
        path = directory / "manifest.json"
        path.write_text(json.dumps({"complete": True}), encoding="utf-8")
        paths.append({"path": f"{stage}/manifest.json", "bytes": path.stat().st_size,
                      "sha256": file_sha256(path), "key": f"key/{stage}", "version_id": version})
    return {"schema": "pilot-dissertation-sources.1", "kind": kind, "files": paths}


def save_index(root, payload):
    index = root / "sources.json"
    index.write_text(json.dumps(payload), encoding="utf-8")
    return index, file_sha256(index)


def test_source_inventory_rejects_payload_tamper_even_at_same_size(tmp_path):
    index, digest = save_index(tmp_path, source_inventory(tmp_path))
    assert Sources(tmp_path, index, digest).stage("generation")[0]["complete"]
    (tmp_path / "generation/manifest.json").write_text('{"complete": null}', encoding="utf-8")
    with pytest.raises(ValueError, match="integrity validation"):
        Sources(tmp_path, index, digest)


def test_source_inventory_rejects_wrong_index_digest_and_duplicate(tmp_path):
    payload = source_inventory(tmp_path)
    payload["files"].append(payload["files"][0])
    index, digest = save_index(tmp_path, payload)
    with pytest.raises(ValueError, match="index hash"):
        Sources(tmp_path, index, "sha256:" + "a" * 64)
    with pytest.raises(ValueError, match="duplicate source"):
        Sources(tmp_path, index, digest)


def test_cloud_capture_requires_version_for_every_file(tmp_path):
    payload = source_inventory(tmp_path, "aws_scientific_pilot", "immutable-version")
    index, digest = save_index(tmp_path, payload)
    assert Sources(tmp_path, index, digest)
    payload["files"][-1]["version_id"] = "null"
    index, digest = save_index(tmp_path, payload)
    with pytest.raises(ValueError, match="exact object versions"):
        Sources(tmp_path, index, digest)


def test_source_inventory_rejects_traversal_and_missing_stage(tmp_path):
    payload = source_inventory(tmp_path)
    payload["files"][-1]["path"] = "reduction/../generation/manifest.json"
    index, digest = save_index(tmp_path, payload)
    with pytest.raises(ValueError, match="invalid manifest path"):
        Sources(tmp_path, index, digest)
    payload["files"].pop()
    index, digest = save_index(tmp_path, payload)
    with pytest.raises(ValueError, match="exact stage inventory"):
        Sources(tmp_path, index, digest)


def test_missing_telemetry_is_distinct_from_zero():
    assert _scalar_number(None, "steps", optional=True) is None
    assert _scalar_number(0, "steps") == 0
    for value in (None, float("inf"), float("nan"), -1, True):
        with pytest.raises(ValueError, match="invalid steps"):
            _scalar_number(value, "steps")


def test_duplicate_trial_cannot_replace_first_row():
    with pytest.raises(ValueError, match="duplicate outcome"):
        _unique([{"unit_id": "attempt-0"}, {"unit_id": "attempt-0"}], lambda row: row["unit_id"], "outcome")

