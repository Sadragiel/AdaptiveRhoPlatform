"""Portable bounded selection; host owns materialization, deadline and publication."""
import json
import os
from pathlib import Path
import re

from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import inventory
from adaptive_rho.selection.selector import SelectorSettings, checked_manifest, checked_model, run as select
from adaptive_rho.selection.validate import validate


def run(workspace: Path, configuration: Path) -> dict:
    workspace = workspace.resolve(strict=True)
    config_hash = sha256_file(configuration)
    settings = SelectorSettings.load(configuration)
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', settings.experiment_id):
        raise ValueError('invalid selection identity')
    if (settings.candidate_root, settings.model_root, settings.output_root) != (
            'artifacts/generation', 'artifacts/training', 'artifacts/selection'):
        raise ValueError('selection requires fixed materialized paths')
    if (settings.allowed_r, settings.sample_counts, settings.sample_repeats,
            settings.probe_steps, settings.probe_repeats) != ((8,), (64, 128), 2, 32, 2):
        raise ValueError('unapproved selection smoke envelope')
    if settings.neural_top_k > 4 or settings.exact_max_subgroup_order > 10000:
        raise ValueError('selection limits exceeded')
    artifacts = workspace / 'artifacts'
    sources = [artifacts / name for name in ('generation', 'evaluation', 'training')]
    if artifacts.is_symlink() or any(p.is_symlink() or not p.is_dir() for p in sources):
        raise ValueError('invalid materialized inputs')
    before = [inventory(p) for p in sources]
    if sum(f['bytes'] for entries in before for f in entries) > 100000000:
        raise ValueError('selection input budget exceeded')
    generated, _ = checked_manifest(sources[0])
    checked_model(sources[2])
    if len(generated['entries']) > 10:
        raise ValueError('selection context budget exceeded')
    held = [e for e in generated['entries'] if json.loads(
        safe_path(sources[0], e['context_path']).read_text())['split'] == 'test']
    if not held or settings.context_indices != (held[0]['context_index'],):
        raise ValueError('selection must use first held-out source context')
    candidates = [json.loads(line) for line in safe_path(sources[0], held[0]['candidate_path']).read_text().splitlines()]
    if len(candidates) > 4:
        raise ValueError('selection candidate budget exceeded')
    authored = next(c['candidate_id'] for c in candidates if c['family'] == 'structured')
    if settings.hand_authored_candidate_ids != (authored,):
        raise ValueError('hand-authored baseline differs from fixed source')
    output = artifacts / 'selection'
    if output.exists() or output.is_symlink():
        raise ValueError('selection output exists; fresh attempt required')
    if sha256_file(configuration) != config_hash:
        raise ValueError('selection settings changed')
    fd = os.open(workspace / 'selection-started', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    select(settings, workspace)
    validation = validate(configuration, workspace)
    if [inventory(p) for p in sources] != before or sha256_file(configuration) != config_hash:
        raise ValueError('selection inputs changed')
    atomic_json(output / 'v2-held-out.json', held[0])
    receipt = {'schema_version': '2.0.0', 'stage': 'selection', 'experiment_id': settings.experiment_id,
               'settings_sha256': config_hash, 'model_sha256': sha256_file(sources[2] / 'accepted-model.onnx'),
               'validation': validation}
    atomic_json(output / 'v2-selection-lineage.json', receipt)
    return receipt
