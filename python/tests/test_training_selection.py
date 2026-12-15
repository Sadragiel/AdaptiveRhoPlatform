from dataclasses import replace
from pathlib import Path
import json
import runpy

import pytest
import torch

from adaptive_rho.neural import train as training
from adaptive_rho.neural.scorer import TensorDataset


def metrics(spearman, regret=0.1, rmse=0.2):
    return {"mean_regret": regret, "spearman": spearman, "rmse": rmse}


@pytest.mark.parametrize("left,right,winner", [
    (metrics(-0.2), metrics(0.0), 29),
    (metrics(0.0), metrics(-0.2), 17),
    (metrics(0.0), metrics(0.2), 29),
    (metrics(None), metrics(0.0), 29),
    (metrics(-0.0), metrics(0.0, rmse=0.1), 29),
    (metrics(0.0, regret=0.05), metrics(0.8), 17),
    (metrics(0.0), metrics(0.0), 17),
    (metrics(None, rmse=0.01), metrics(-1.0), 29),
])
def test_accepted_seed_uses_zero_correlation_and_lexicographic_order(left, right, winner):
    results = {"17": {"validation": left}, "29": {"validation": right}}
    assert training.select_accepted_seed((17, 29), results) == winner


def test_zero_correlation_does_not_use_undefined_fallback():
    assert training.validation_selection_key(metrics(0.0)) == (0.1, False, 0.0, 0.2)
    assert training.validation_selection_key(metrics(None)) == (0.1, True, 0.0, 0.2)


@pytest.mark.parametrize("correlations,chosen_epoch", [([-0.2, 0.0], 1), ([0.0, -0.2], 0)])
def test_checkpoint_selection_retains_zero_correlation(monkeypatch, correlations, chosen_epoch):
    settings_path = Path(__file__).resolve().parents[2] / "configs/neural/step08-calibration.json"
    settings = replace(training.TrainingSettings.load(settings_path), hidden_size=8, epochs=2, patience=2)
    torch.manual_seed(101)
    data = TensorDataset(torch.rand(4, 64, 4), torch.ones(4, 64), torch.rand(4, 8),
                         torch.linspace(0, 1, 4), ("a", "b", "c", "d"), ("ctx",)*4,
                         ("ctx:r8",)*4, ("train",)*4)
    snapshots = []
    original_predictions = training.model_predictions

    def predict(model, dataset):
        snapshots.append({name: value.clone() for name, value in model.state_dict().items()})
        return original_predictions(model, dataset)

    values = iter([metrics(x) for x in correlations] + [metrics(correlations[chosen_epoch])])
    monkeypatch.setattr(training, "model_predictions", predict)
    monkeypatch.setattr(training, "evaluation_metrics", lambda *args: next(values))
    model, result, curve, _ = training.train_seed(settings, 17, data, data)
    assert len(curve) == 2
    assert result["spearman"] == 0.0
    assert any(not torch.equal(snapshots[0][name], snapshots[1][name]) for name in snapshots[0])
    assert all(torch.equal(value, snapshots[chosen_epoch][name]) for name, value in model.state_dict().items())


def test_results_audit_detects_changed_checkpoint_and_seed_without_rewriting_inputs(tmp_path):
    script = Path(__file__).resolve().parents[2] / "scripts/audit-spearman-zero-results.py"
    audit = runpy.run_path(str(script))["audit"]
    root = tmp_path / "saved"
    root.mkdir()
    curves = {"17": [
        {"epoch": 1, "validation_mean_regret": 0.1, "validation_spearman": -0.2, "validation_rmse": 0.2},
        {"epoch": 2, "validation_mean_regret": 0.1, "validation_spearman": 0.0, "validation_rmse": 0.2},
    ]}
    saved = {"accepted_seed": 17, "seed_results": {
        "17": {"validation": metrics(-0.2)}, "29": {"validation": metrics(0.0)},
    }}
    for filename, content in (("training-curves.json", curves), ("metrics.json", saved)):
        (root / filename).write_text(json.dumps(content), encoding="utf-8")
    originals = {p.name: p.read_bytes() for p in root.iterdir()}
    output = tmp_path / "report.json"
    audit(root, output)
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["summary"]["changed_curve_files"] == 1
    assert report["summary"]["changed_or_inconsistent_metric_files"] == 1
    assert report["summary"]["zero_spearman_epochs"] == 1
    assert report["summary"]["errors"] == 0
    assert originals == {p.name: p.read_bytes() for p in root.iterdir()}
