"""Run ONLY tiny calibration in a network-disabled, resource-bounded container.

Repository inputs and this verifier are mounted read-only at /workspace.
ADAPTIVE_PILOT_CODE_ROOT=/app exercises packaged worker code; /workspace
exercises mounted source code. Outputs stay in disposable /tmp.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

code_root = Path(os.environ.get("ADAPTIVE_PILOT_CODE_ROOT", "/workspace"))
assert code_root in (Path("/workspace"), Path("/app"))
assert (code_root/"python/adaptive_rho/pilot/stages.py").is_file()
sys.path.insert(0, str(code_root/"python"))
from adaptive_rho.analysis.profile import profile_hash
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot.stages import run
from adaptive_rho.pilot.materialize import prepare
from adaptive_rho.pilot.validation import verify_outcomes
from adaptive_rho.analysis.pilot import analyze
from adaptive_rho.spectral.pipeline import file_sha256

project = Path("/workspace")
profile = json.loads((project/"configs/pilot/local-calibration-profile-v1.json").read_text())
assert profile["data_role"] == "calibration" and profile["context_count"] == 20 and profile["epochs"] == 2
workspace = Path(tempfile.mkdtemp(prefix="pilot-runtime-", dir="/tmp"))
configuration = workspace/"generation.json"
configuration.write_text(json.dumps(compile_settings(profile, "artifacts/pilot", "pre-pilot-calibration")["generation"]))
generator = (code_root/"generator/AdaptiveRho.Cli.dll") if code_root == Path("/app") else (
    project/"src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll")
assert generator.is_file()
cli = ["/usr/share/dotnet/dotnet", str(generator)]


def execute(args):
    result = subprocess.run(cli+args, capture_output=True, text=True, timeout=90)
    if result.returncode:
        raise RuntimeError(f"local portable CLI failure {result.returncode}: {result.stderr[-1600:]}")


execute(["generate-pilot-worker", str(configuration), "--workspace", str(workspace),
         "--settings-sha256", file_sha256(configuration)])
for stage in ("generation", "evaluation", "training", "selection-r8"):
    run(workspace, profile, profile_hash(profile), "pre-pilot-calibration", stage)
root = workspace/"artifacts/pilot"
prepared = prepare(profile, workspace, root/"generation", root/"model", {8: root/"selection-r8"}, root/"series", labels=root/"labels")
args = ["rehearse-pilot-worker", str(root/"series/series-plan.json"), "--workspace", str(workspace)]
execute(args)
before = file_sha256(root/"series/local-rehearsal-results.json")
execute(args)
assert file_sha256(root/"series/local-rehearsal-results.json") == before
rows = json.loads((root/"series/local-rehearsal-results.json").read_text())
verification = verify_outcomes(workspace, root/"series", rows)
analysis = analyze(rows, baseline="random_static", expected_units=json.loads((root/"series/series-plan.json").read_text()), data_role="calibration")
print(json.dumps({"status": "actual_container_calibration_pass", "release_image_verified": code_root == Path("/app"),
                  "code_delivery": "packaged_image" if code_root == Path("/app") else "read_only_mount", "profile_hash": profile_hash(profile),
                  "unit_count": prepared["unit_count"], "equation_verification": verification,
                  "resume_unchanged": True, "method_count": len(analysis["summaries"]), "aws_calls": 0}, sort_keys=True))
