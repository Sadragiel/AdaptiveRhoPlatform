from pathlib import Path

import pytest

from adaptive_rho.local_platform import atomic_json
from adaptive_rho.scientific_local_v2 import ROOT, read
from adaptive_rho.scientific_training_worker_v2 import run


def configuration(tmp_path, **overrides):
    settings = read(ROOT / 'configs/neural/step08-calibration.json')
    settings.update(experiment_id='v2-unit', candidate_root='artifacts/generation',
                    label_root='artifacts/evaluation', output_root='artifacts/training',
                    hidden_size=8, epochs=2, patience=2, top_k=1)
    settings.update(overrides)
    path = tmp_path / 'config.json'
    atomic_json(path, settings)
    return path


def test_fixed_paths_before_training(tmp_path):
    with pytest.raises(ValueError, match='fixed materialized paths'):
        run(tmp_path, configuration(tmp_path, output_root='artifacts/other'))
    assert not (tmp_path / 'training-started').exists()


def test_expanded_workload_refused(tmp_path):
    with pytest.raises(ValueError, match='smoke envelope'):
        run(tmp_path, configuration(tmp_path, epochs=100))
    assert not (tmp_path / 'training-started').exists()


def prepare(tmp_path, monkeypatch):
    import adaptive_rho.scientific_local_v2 as graph
    import torch
    for name in ('generation', 'evaluation'):
        atomic_json(tmp_path / 'artifacts' / name / 'manifest.json', {})
    monkeypatch.setattr(graph, 'validate_training_inputs', lambda *args: {'split_rows': {'train': 32, 'validation': 4, 'test': 4}})
    monkeypatch.setattr(torch.cuda, 'is_available', lambda: False)
    return configuration(tmp_path)


def test_failed_attempt_cannot_retrain_same_workspace(tmp_path, monkeypatch):
    import adaptive_rho.neural.train as trainer
    config = prepare(tmp_path, monkeypatch)
    calls = []
    def fail(*args):
        calls.append(True)
        raise RuntimeError('synthetic training failure')
    monkeypatch.setattr(trainer, 'run', fail)
    with pytest.raises(RuntimeError, match='synthetic'):
        run(tmp_path, config)
    with pytest.raises(FileExistsError):
        run(tmp_path, config)
    assert len(calls) == 1
    assert not (tmp_path / 'artifacts/training/v2-training-lineage.json').exists()


def test_existing_output_is_preserved(tmp_path, monkeypatch):
    config = prepare(tmp_path, monkeypatch)
    target = tmp_path / 'artifacts/training/previous.json'
    atomic_json(target, {'preserve': True})
    before = target.read_bytes()
    with pytest.raises(ValueError, match='fresh attempt'):
        run(tmp_path, config)
    assert target.read_bytes() == before
