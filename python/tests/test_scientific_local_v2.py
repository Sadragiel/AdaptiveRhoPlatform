import json
from pathlib import Path
import uuid

import pytest

from adaptive_rho import scientific_local_v2 as graph


class FakeGraph(graph.ScientificLocalV2):
    def execute(self, stage: str, output: Path):
        output.mkdir()
        graph.atomic_json(output / 'result.json', {'stage': stage})


def make(monkeypatch, tmp_path):
    monkeypatch.setattr(graph, 'ROOT', tmp_path)
    for folder, name in [('generation', 'step06-smoke.json'), ('spectral', 'step07-smoke.json'),
                         ('neural', 'step08-calibration.json'), ('selection', 'step09-smoke.json'), ('local', 'step12-smoke.json')]:
        graph.atomic_json(tmp_path / 'configs' / folder / name, {})
    return FakeGraph(uuid.uuid4().hex)


def test_restart_preserves_completed_training_and_finishes_graph(monkeypatch, tmp_path):
    first = make(monkeypatch, tmp_path)
    assert first.run('training')['stages'] == 3
    before = (first.output / 'training.json').read_bytes()
    second = FakeGraph(first.run_id)
    assert second.run()['complete']
    assert (first.output / 'training.json').read_bytes() == before
    assert len(list((first.output / 'attempts/training').iterdir())) == 1


def test_corruption_never_silently_retrains(monkeypatch, tmp_path):
    item = make(monkeypatch, tmp_path)
    item.run('training')
    (item.paths['training'] / 'result.json').write_text('{}')
    with pytest.raises(ValueError, match='changed'):
        FakeGraph(item.run_id).run()
    assert not (item.output / 'selection.json').exists()


def test_lineage_change_and_ownership_block_resume(monkeypatch, tmp_path):
    item = make(monkeypatch, tmp_path)
    item.run('training')
    checkpoint = item.output / 'training.json'
    value = graph.read(checkpoint)
    value['dependencies'] = []
    graph.atomic_json(checkpoint, value)
    with pytest.raises(ValueError, match='lineage'):
        FakeGraph(item.run_id).run()
    (item.output / 'exclusive.lock').touch()
    with pytest.raises(FileExistsError):
        FakeGraph(item.run_id).run()


def test_configuration_drift_and_unsafe_id_fail(monkeypatch, tmp_path):
    item = make(monkeypatch, tmp_path)
    item.run('generation')
    graph.atomic_json(tmp_path / 'configs/generation/step06-smoke.json', {'changed': True})
    with pytest.raises(ValueError, match='config'):
        FakeGraph(item.run_id).run()
    with pytest.raises(ValueError):
        FakeGraph('../escape')
