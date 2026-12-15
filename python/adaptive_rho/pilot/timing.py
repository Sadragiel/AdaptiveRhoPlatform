"""Collect existing local timing receipts; never rerun or infer cloud timings."""
import json
import math
from pathlib import Path

from adaptive_rho.pilot.materialize import checked_file
from adaptive_rho.spectral.pipeline import file_sha256


def calibration_timings(root: Path) -> dict:
    root = root.resolve(strict=True)
    binding = json.loads((root/"binding.json").read_text())
    stages, receipts = {}, {}
    for stage in ("generation", "evaluation", "training", "selection", "prepare", "solve", "independent-validation", "analysis"):
        path = root/"journal"/(stage+"-receipt.json")
        receipt = json.loads(path.read_text())
        elapsed = receipt.get("elapsed_seconds")
        if (receipt.get("binding") != binding or receipt.get("stage") != stage or
                receipt.get("environment") != "local_calibration_not_aws" or
                type(elapsed) not in (int, float) or not math.isfinite(elapsed) or elapsed < 0):
            raise ValueError("invalid or mixed timing receipt")
        stages[stage] = {"elapsed_seconds": elapsed, "receipt_sha256": file_sha256(path)}
        receipts[stage] = receipt
    observations = {}
    for stage, directory in (("training", "model"), ("selection", "selection-r8")):
        expected = receipts[stage]["outputs"][directory]["runtime.json"]
        path = checked_file(root, directory+"/runtime.json", expected)
        observations[stage] = {"runtime_sha256": expected, "observation": json.loads(path.read_text())}
    return {"schema_version": "pilot-calibration-timing.1", "binding_sha256": file_sha256(root/"binding.json"),
            "stages": stages, "details": observations,
            "scope": "local CPU wall observations, not AWS startup/billing/network time",
            "cloud_startup_seconds": None, "queue_store_network_seconds": None,
            "warning": "Child timers overlap stage timers; do not sum nested observations."}
