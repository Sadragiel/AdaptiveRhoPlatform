"""Bounded portable spectral stage; no AWS or resume of an old worker attempt."""
import json
import os
import re
from pathlib import Path
from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import inventory, validate_training_inputs
from adaptive_rho.spectral.pipeline import SpectralSettings, load_input_manifest, run as evaluate
from adaptive_rho.selection.selector import hard_validate


def run(workspace: Path, configuration: Path) -> dict:
    workspace = workspace.resolve(strict=True)
    config_hash = sha256_file(configuration)
    settings = SpectralSettings.load(configuration)
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', settings.experiment_id):
        raise ValueError('invalid evaluation identity')
    if (settings.input_root, settings.output_root) != ('artifacts/generation', 'artifacts/evaluation'):
        raise ValueError('evaluation requires fixed materialized paths')
    if (settings.sample_counts, settings.repeats, settings.exact_max_subgroup_order, settings.top_k) != ((64, 128), 2, 4096, 1):
        raise ValueError('unapproved evaluation smoke envelope')
    artifacts = workspace / 'artifacts'
    source, output = artifacts / 'generation', artifacts / 'evaluation'
    if artifacts.is_symlink() or source.is_symlink() or not source.is_dir():
        raise ValueError('invalid evaluation input directory')
    before = inventory(source)
    if sum(f['bytes'] for f in before) > 100000000:
        raise ValueError('evaluation input budget exceeded')
    manifest, source_hash = load_input_manifest(source)
    if not 1 <= len(manifest['entries']) <= 10:
        raise ValueError('evaluation context budget exceeded')
    count = 0
    for entry in manifest['entries']:
        context_path = safe_path(source, entry['context_path'])
        candidate_path = safe_path(source, entry['candidate_path'])
        if sha256_file(context_path) != entry['context_sha256'] or sha256_file(candidate_path) != entry['candidate_sha256']:
            raise ValueError('evaluation input hash mismatch')
        context = json.loads(context_path.read_text())
        if not 9 <= int(context['modulus']).bit_length() <= 11 or not 2 <= int(context['subgroup_order']) <= 4096:
            raise ValueError('evaluation field/group budget exceeded')
        candidates = [json.loads(line) for line in candidate_path.read_text().splitlines() if line]
        count += len(candidates)
        if count > 40 or len(candidates) > 4:
            raise ValueError('evaluation candidate budget exceeded')
        for candidate in candidates:
            hard_validate(context, candidate, (8,))
    if count != manifest['candidate_rows'] or len(manifest['entries']) != manifest['completed_contexts']:
        raise ValueError('evaluation input count mismatch')
    if output.exists() or output.is_symlink():
        raise ValueError('evaluation output exists; fresh attempt required')
    if sha256_file(configuration) != config_hash:
        raise ValueError('evaluation settings changed')
    descriptor = os.open(workspace / 'evaluation-started', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(descriptor)
    result = evaluate(settings, workspace)
    if not result['complete'] or result['label_rows'] != count:
        raise ValueError('incomplete evaluation')
    dataset = validate_training_inputs(source, output)
    if inventory(source) != before or sha256_file(configuration) != config_hash:
        raise ValueError('evaluation inputs changed')
    receipt = {'schema_version': '2.0.0', 'stage': 'evaluation', 'experiment_id': settings.experiment_id,
               'settings_sha256': config_hash, 'input_manifest_sha256': source_hash,
               'manifest_sha256': sha256_file(output / 'manifest.json'), 'label_rows': count, 'dataset': dataset}
    atomic_json(output / 'v2-evaluation-lineage.json', receipt)
    return receipt
