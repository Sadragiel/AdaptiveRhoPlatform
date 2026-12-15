import pytest
from adaptive_rho.local_platform import atomic_json
from adaptive_rho.scientific_local_v2 import ROOT, read
from adaptive_rho.scientific_evaluation_worker_v2 import run


def config(tmp_path, **overrides):
    settings = read(ROOT / 'configs/spectral/step07-smoke.json')
    settings.update(input_root='artifacts/generation', output_root='artifacts/evaluation', sample_counts=[64, 128], repeats=2)
    settings.update(overrides)
    path = tmp_path / 'settings.json'
    atomic_json(path, settings)
    return path


def test_evaluation_paths_rejected_before_start(tmp_path):
    with pytest.raises(ValueError, match='fixed materialized paths'):
        run(tmp_path, config(tmp_path, output_root='artifacts/other'))
    assert not (tmp_path / 'evaluation-started').exists()


def test_expanded_evaluation_rejected_before_start(tmp_path):
    with pytest.raises(ValueError, match='smoke envelope'):
        run(tmp_path, config(tmp_path, exact_max_subgroup_order=1000000))
    assert not (tmp_path / 'evaluation-started').exists()
