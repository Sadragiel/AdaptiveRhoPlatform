import json
import pytest
from adaptive_rho.pilot.timing import calibration_timings
from adaptive_rho.spectral.pipeline import file_sha256


def fixture(root):
    (root/"journal").mkdir()
    (root/"binding.json").write_text('{"fixture":true}')
    for folder in ("model", "selection-r8"):
        (root/folder).mkdir()
        (root/folder/"runtime.json").write_text('{"observed":true}')
    for stage in ("generation", "evaluation", "training", "selection", "prepare", "solve", "independent-validation", "analysis"):
        outputs = {}
        if stage in ("training", "selection"):
            folder = "model" if stage == "training" else "selection-r8"
            outputs[folder] = {"runtime.json": file_sha256(root/folder/"runtime.json")}
        (root/"journal"/(stage+"-receipt.json")).write_text(json.dumps({"binding": {"fixture": True}, "stage": stage,
            "environment": "local_calibration_not_aws", "elapsed_seconds": 1, "outputs": outputs}))


def test_timing_is_bound_and_does_not_invent_cloud_measurements(tmp_path):
    fixture(tmp_path)
    report = calibration_timings(tmp_path)
    assert len(report["stages"]) == 8
    assert report["cloud_startup_seconds"] is None
    (tmp_path/"model/runtime.json").write_text('{}')
    with pytest.raises(ValueError, match="integrity"):
        calibration_timings(tmp_path)


def test_receipt_from_another_run_is_rejected(tmp_path):
    fixture(tmp_path)
    path = tmp_path/"journal/solve-receipt.json"
    raw = json.loads(path.read_text())
    raw["binding"] = {"other": True}
    path.write_text(json.dumps(raw))
    with pytest.raises(ValueError, match="mixed"):
        calibration_timings(tmp_path)
