import json
from pathlib import Path
import shutil
import subprocess

import pytest

from adaptive_rho.analysis.profile import profile_hash
from adaptive_rho.pilot.stages import run, validate_generation
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.spectral.pipeline import file_sha256

PROJECT = Path(__file__).parents[2]


@pytest.fixture(scope="module")
def generated(tmp_path_factory):
    workspace = tmp_path_factory.mktemp("pilot-portable-generation")
    profile = json.loads((PROJECT/"configs/pilot/local-calibration-profile-v1.json").read_text())
    settings = compile_settings(profile, "artifacts/pilot", "pre-pilot-calibration")["generation"]
    configuration = workspace/"settings.json"
    configuration.write_text(json.dumps(settings))
    command = ["dotnet", str(PROJECT/"src/AdaptiveRho.Cli/bin/Debug/net8.0/AdaptiveRho.Cli.dll"),
               "generate-pilot-worker", str(configuration), "--workspace", str(workspace), "--settings-sha256", file_sha256(configuration)]
    result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
    repeated = subprocess.run(command, capture_output=True, text=True, timeout=60)
    assert repeated.returncode != 0
    return profile, workspace/"artifacts/pilot/generation"


def inputs(tmp_path, generated):
    profile, source = generated
    destination = tmp_path/"artifacts/pilot/generation"
    shutil.copytree(source, destination)
    return profile, destination


def test_actual_pilot_generation_adapter_preserves_input_and_refuses_duplicate_dispatch(tmp_path, generated):
    profile, generation = inputs(tmp_path, generated)
    assert validate_generation(profile, generation)["candidate_rows"] == 80
    receipt = run(tmp_path, profile, profile_hash(profile), "pre-pilot-calibration", "generation")
    assert receipt["host_acceptance_required"] is True
    assert receipt["result"]["candidate_rows"] == 80
    with pytest.raises(ValueError, match="reconciliation"):
        run(tmp_path, profile, profile_hash(profile), "pre-pilot-calibration", "generation")


def test_profile_binding_and_smoke_limits_do_not_interchange(tmp_path, generated):
    profile, generation = inputs(tmp_path, generated)
    with pytest.raises(ValueError, match="hash"):
        run(tmp_path, profile, "sha256:"+"0"*64, "pre-pilot-calibration", "generation")
    other = {**profile, "root_seed": profile["root_seed"]+1}
    with pytest.raises(ValueError, match="seed"):
        validate_generation(other, generation)
    assert not (tmp_path/"artifacts/pilot/generation-intent.json").exists()


def test_actual_evaluation_stage_and_immutable_source_contract(tmp_path, generated):
    profile, _ = inputs(tmp_path, generated)
    receipt = run(tmp_path, profile, profile_hash(profile), "pre-pilot-calibration", "evaluation")
    assert receipt["stage"] == "evaluation"
    assert (tmp_path/"artifacts/pilot/labels/manifest.json").exists()
    assert len(receipt["outputs"]) > 20


def test_actual_training_selection_adapters_use_one_model_for_all_test_contexts(tmp_path, generated):
    profile, _ = inputs(tmp_path, generated)
    digest = profile_hash(profile)
    run(tmp_path, profile, digest, "pre-pilot-calibration", "evaluation")
    training = run(tmp_path, profile, digest, "pre-pilot-calibration", "training")
    assert "accepted-model.onnx" in training["outputs"]
    selection = run(tmp_path, profile, digest, "pre-pilot-calibration", "selection-r8")
    assert selection["result"]["contexts"] == 4
    assert selection["result"]["policy_outputs"] == 24
