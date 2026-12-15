"""One resumable, bounded calibration pipeline using the real math/ML handlers.

Explicitly local-only and calibration-only. This is not the AWS pilot launcher.
An intent without a receipt is UNKNOWN and is never automatically redispatched.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import time

from adaptive_rho.analysis.profile import validate_profile, profile_hash
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.spectral.pipeline import canonical_bytes, sha256, file_sha256


def exclusive(path: Path, value: dict) -> None:
    with path.open("xb") as stream:
        stream.write(canonical_bytes(value, indent=2))
        stream.flush()
        os.fsync(stream.fileno())


def inventory(root: Path) -> dict:
    files = {}
    total = 0
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError("linked rehearsal artifact refused")
        if path.is_file():
            total += path.stat().st_size
            if total > 128*1024*1024:
                raise ValueError("rehearsal artifacts exceed 128 MiB")
            files[path.relative_to(root).as_posix()] = file_sha256(path)
    return files


def run(profile: dict, project: Path, output: Path) -> dict:
    validate_profile(profile)
    if (profile["data_role"] != "calibration" or profile["context_count"] != 20 or
            profile["epochs"] != 2 or len(profile["solver_seeds"]) != 1 or profile["r_values"] != [8] or
            profile["pool_size_per_context_per_r"] != 4):
        raise ValueError("local rehearsal accepts only the bounded 20-context calibration, never pilot holdout")
    project = project.resolve(strict=True)
    output = output.resolve()
    if project/"artifacts" not in output.parents:
        raise ValueError("rehearsal output must be below artifacts")
    dll = project/"src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll"
    if not dll.is_file():
        raise ValueError("build the checked .NET CLI before rehearsal")
    source_files = [p for root in (project/"src", project/"python/adaptive_rho") for p in root.rglob("*")
                    if p.is_file() and p.suffix in (".cs", ".csproj", ".py") and not {"obj", "bin", "__pycache__"}.intersection(p.parts)]
    binding = {"schema_version": "pilot-rehearsal.1", "profile_hash": profile_hash(profile),
               "cli_sha256": file_sha256(dll),
               "runtime_files": {p.name: file_sha256(p) for p in sorted(dll.parent.iterdir())
                                 if p.is_file() and p.suffix in (".dll", ".json")},
               "source_hash": sha256(canonical_bytes({p.relative_to(project).as_posix(): file_sha256(p) for p in sorted(source_files)}))}
    settings = compile_settings(profile, output.relative_to(project).as_posix(), "pre-pilot-calibration")
    if output.exists():
        if json.loads((output/"binding.json").read_text()) != binding:
            raise ValueError("rehearsal profile/code changed; previous evidence cannot be resumed as new code")
    else:
        output.mkdir(parents=True)
        exclusive(output/"binding.json", binding)
        (output/"journal").mkdir()
        for name in ("generation", "evaluation", "training"):
            exclusive(output/(name+"-settings.json"), settings[name])
        exclusive(output/"selection-settings.json", settings["selections"]["8"])
    expected_configs = {**{name: settings[name] for name in ("generation", "evaluation", "training")},
                        "selection": settings["selections"]["8"]}
    for name, expected in expected_configs.items():
        if json.loads((output/(name+"-settings.json")).read_text()) != expected:
            raise ValueError("settings changed after immutable preparation")

    def stage(name, artifact_names, operation):
        intent = output/"journal"/(name+"-intent.json")
        receipt = output/"journal"/(name+"-receipt.json")
        def outputs():
            result = {}
            for item in artifact_names:
                path = output/item
                if not path.exists():
                    raise ValueError("stage output missing")
                result[item] = inventory(path) if path.is_dir() else file_sha256(path)
            return result
        if receipt.exists():
            record = json.loads(receipt.read_text())
            if record["binding"] != binding or record["outputs"] != outputs():
                raise ValueError("completed stage receipt/input mismatch")
            return
        if intent.exists():
            raise ValueError(f"unresolved {name} intent: reconcile existing artifacts, no automatic rerun")
        exclusive(intent, {"binding": binding, "stage": name})
        start = time.perf_counter()
        operation()
        exclusive(receipt, {"binding": binding, "stage": name, "elapsed_seconds": time.perf_counter()-start,
                            "outputs": outputs(), "environment": "local_calibration_not_aws"})

    def command(*args):
        completed = subprocess.run(["dotnet", str(dll), *map(str, args)], cwd=project,
                                   capture_output=True, text=True, timeout=180, check=False)
        if completed.returncode:
            raise RuntimeError(f"bounded local CLI failed ({completed.returncode}): {completed.stderr[-2000:]}")

    stage("generation", ["generation"], lambda: command("generate-candidates", output/"generation-settings.json"))
    from adaptive_rho.spectral.pipeline import SpectralSettings, run as label
    stage("evaluation", ["labels"], lambda: label(SpectralSettings.load(output/"evaluation-settings.json"), project))
    import torch
    if torch.cuda.is_available():
        raise ValueError("calibration requires CPU runtime")
    torch.set_num_threads(1)
    from adaptive_rho.neural.train import TrainingSettings, run as train
    stage("training", ["model"], lambda: train(TrainingSettings.load(output/"training-settings.json"), project))
    from adaptive_rho.selection.selector import SelectorSettings, run as select
    stage("selection", ["selection-r8"], lambda: select(SelectorSettings.load(output/"selection-settings.json"), project))
    from adaptive_rho.pilot.materialize import prepare
    stage("prepare", ["series/manifest.json", "series/profile.json", "series/semantic-binding.json", "series/series-plan.json", "series/units"], lambda:
          prepare(profile, project, output/"generation", output/"model", {8: output/"selection-r8"}, output/"series", labels=output/"labels"))
    stage("solve", ["series/local-rehearsal", "series/local-rehearsal-results.json"], lambda:
          command("rehearse-pilot-series", output/"series/series-plan.json"))
    from adaptive_rho.pilot.validation import verify_outcomes
    stage("independent-validation", ["equation-validation.json"], lambda: exclusive(output/"equation-validation.json",
        verify_outcomes(project, output/"series", json.loads((output/"series/local-rehearsal-results.json").read_text()))))
    from adaptive_rho.analysis.pilot import analyze
    stage("analysis", ["analysis.json"], lambda: exclusive(output/"analysis.json", analyze(
        json.loads((output/"series/local-rehearsal-results.json").read_text()), baseline="random_static",
        expected_units=json.loads((output/"series/series-plan.json").read_text()), data_role="calibration")))
    return {"status": "local_calibration_complete", "profile_hash": binding["profile_hash"],
            "stages": 8, "aws_calls": 0, "scientific_pilot": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(run(json.loads(args.profile.read_text()), args.project, args.output), sort_keys=True))


if __name__ == "__main__":
    main()
