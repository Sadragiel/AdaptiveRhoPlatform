import pytest
from adaptive_rho.local_platform import atomic_json
from adaptive_rho.scientific_local_v2 import ROOT, read
from adaptive_rho.scientific_selection_worker_v2 import run


def config(tmp_path, **overrides):
    settings = read(ROOT / 'configs/selection/step09-smoke.json')
    settings.update(candidate_root='artifacts/generation', model_root='artifacts/training', output_root='artifacts/selection',
                    allowed_r=[8], sample_counts=[64, 128], sample_repeats=2, probe_steps=32, probe_repeats=2)
    settings.update(overrides)
    path = tmp_path / 'config.json'
    atomic_json(path, settings)
    return path


def test_wrong_paths_never_start_selector(tmp_path):
    with pytest.raises(ValueError, match='fixed materialized paths'):
        run(tmp_path, config(tmp_path, output_root='artifacts/other'))
    assert not (tmp_path / 'selection-started').exists()


def test_expanded_selector_refused_before_input_access(tmp_path):
    with pytest.raises(ValueError, match='smoke envelope'):
        run(tmp_path, config(tmp_path, probe_steps=100000))
    assert not (tmp_path / 'selection-started').exists()
