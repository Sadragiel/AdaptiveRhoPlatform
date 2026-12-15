import json
from pathlib import Path

import pytest

from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.neural.train import TrainingSettings
from adaptive_rho.spectral.pipeline import SpectralSettings
from adaptive_rho.selection.selector import SelectorSettings


def profile():
    return json.loads((Path(__file__).parents[2]/"configs/pilot/protocol-draft-v1.json").read_text())


def test_compiler_reaches_actual_handler_contracts_without_smoke_limits(tmp_path):
    compiled = compile_settings(profile(), "artifacts/pilot/test", "pilot-test")
    assert compiled["generation"]["context_count"] == 40
    for name, loader in (("evaluation", SpectralSettings), ("training", TrainingSettings)):
        config = tmp_path/(name+".json")
        config.write_text(json.dumps(compiled[name]))
        loader.load(config)
    config = tmp_path/"selection.json"
    config.write_text(json.dumps(compiled["selections"]["8"]))
    settings = SelectorSettings.load(config)
    assert settings.context_indices == (16, 17, 18, 19, 36, 37, 38, 39)
    assert len(settings.hand_authored_candidate_ids) == 8
    assert compiled["execution"]["maximum_units"] == 88 and compiled["execution"]["shard_count"] == 2
    assert compiled["reduction"]["expected_shards"] == 2
    assert compiled == compile_settings(profile(), "artifacts/pilot/test", "pilot-test")


@pytest.mark.parametrize("root", ["/artifacts/x", "artifacts/../x", "artifacts", "artifacts//x", "artifacts\\x", "C:/artifacts/x"])
def test_compiler_refuses_path_escape(root):
    with pytest.raises(ValueError):
        compile_settings(profile(), root, "pilot-test")


def test_multiple_r_compile_separate_selectors_without_cartesian_method_growth():
    p = profile(); p["r_values"] = [8, 16]; p["maximum_task_starts"] = 8
    compiled = compile_settings(p, "artifacts/pilot/test", "pilot-test")
    assert set(compiled["selections"]) == {"8", "16"}
    assert compiled["selections"]["16"]["allowed_r"] == [16]
