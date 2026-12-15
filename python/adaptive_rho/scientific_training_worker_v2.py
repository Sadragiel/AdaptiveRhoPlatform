"""One CPU training stage in a fresh task workspace, without solution discovery.

Host must materialize verified inputs and bound this process with a deadline,
memory limit and cancellation. This module does not fetch S3, dispatch tasks,
release capacity, accept a stage result or send callbacks.
"""
import argparse
import json
import os
from pathlib import Path
import re

from adaptive_rho.local_platform import atomic_json, sha256_file


def run(workspace: Path, configuration: Path) -> dict:
    from adaptive_rho.neural.train import TrainingSettings, run as train
    from adaptive_rho.neural.validate import validate
    from adaptive_rho.scientific_local_v2 import inventory, validate_training_inputs
    import torch

    workspace = workspace.resolve(strict=True)
    configuration_hash = sha256_file(configuration)
    settings = TrainingSettings.load(configuration)
    if sha256_file(configuration) != configuration_hash:
        raise ValueError('configuration changed while loading')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', settings.experiment_id):
        raise ValueError('invalid experiment identity')
    if (settings.candidate_root, settings.label_root, settings.output_root) != (
            'artifacts/generation', 'artifacts/evaluation', 'artifacts/training'):
        raise ValueError('training worker requires fixed materialized paths')
    if (settings.hidden_size, settings.epochs, settings.patience, settings.top_k) != (8, 2, 2, 1) or len(settings.seeds) != 3:
        raise ValueError('unapproved training smoke envelope')
    artifacts = workspace / 'artifacts'
    if artifacts.is_symlink() or not artifacts.is_dir():
        raise ValueError('invalid artifacts directory')
    sources = [artifacts / name for name in ('generation', 'evaluation')]
    for source in sources:
        if source.is_symlink() or not source.is_dir() or source.resolve().parent != artifacts:
            raise ValueError('invalid materialized input directory')
    before = [inventory(source) for source in sources]
    if sum(f['bytes'] for entries in before for f in entries) > 100_000_000:
        raise ValueError('input size exceeds smoke budget')
    metadata = validate_training_inputs(*sources)
    if sum(metadata['split_rows'].values()) > 40:
        raise ValueError('training rows exceed smoke budget')
    if torch.cuda.is_available():
        raise ValueError('CPU-only training runtime required')
    torch.set_num_threads(1)
    output = artifacts / 'training'
    if output.exists() or output.is_symlink():
        raise ValueError('training output already exists; fresh attempt required')
    # Persist intent before training. Failure/replay never overwrites prior output.
    descriptor = os.open(workspace / 'training-started', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(descriptor)
    train(settings, workspace)
    validation = validate(output)
    if [inventory(source) for source in sources] != before or sha256_file(configuration) != configuration_hash:
        raise ValueError('training inputs/configuration changed')
    receipt = {'schema_version': '2.0.0', 'stage': 'training', 'experiment_id': settings.experiment_id,
               'settings_sha256': configuration_hash, 'dataset': metadata,
               'model_sha256': sha256_file(output / 'accepted-model.onnx'),
               'normalization': 'training split only; buffers embedded in accepted-model.onnx',
               'validation': validation}
    atomic_json(output / 'v2-training-lineage.json', receipt)
    return receipt


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', required=True, type=Path)
    parser.add_argument('--configuration', required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(run(args.workspace, args.configuration), sort_keys=True))


if __name__ == '__main__':
    main()
