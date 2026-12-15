"""Compose bounded training artifact integrity and semantic checks, without training.

Files must be supplied by the host's versioned accepted-ancestry reader. This
function proves neither optimizer history nor accuracy on unseen populations.
"""
import json
import re
from adaptive_rho.scientific_validator_request_v2 import _json, _sha
from adaptive_rho.scientific_dataset_validator_v2 import verify_training_dataset
from adaptive_rho.scientific_checkpoint_validator_v2 import verify_checkpoint_selection
from adaptive_rho.selection_rules import matching_selection_rules

ARTIFACTS = {'accepted-model.onnx', 'accepted-model.pt', 'dataset-metadata.json',
             'dataset.npz', 'dependencies.txt', 'metrics.json',
             'onnx-parity-fixture.json', 'training-curves.json'}


def verify_training(files, settings_bytes, contexts, candidates, labels, *, campaign,
                    settings_hash, source_hash, generation_hash, evaluation_hash,
                    check_deadline):
    check_deadline()
    if type(settings_bytes) is not bytes or not 0 < len(settings_bytes) <= 16384:
        raise ValueError('training settings byte budget exceeded')
    for value in (settings_hash, source_hash, generation_hash, evaluation_hash):
        if type(value) is not str or not re.fullmatch(r'sha256:[a-f0-9]{64}', value):
            raise ValueError('invalid host hash')
    if _sha(settings_bytes) != settings_hash:
        raise ValueError('training settings hash mismatch')
    settings = _json(settings_bytes)
    seeds = settings.get('seeds')
    if (type(seeds) is not list or len(seeds) != 3
            or any(type(s) is not int or not 0 <= s < 2**31 for s in seeds) or len(set(seeds)) != 3):
        raise ValueError('unapproved training seeds')
    bound = {'schema_version': '1.0.0', 'trainer_version': 'step08.1', 'experiment_id': campaign,
             'candidate_root': 'artifacts/generation', 'label_root': 'artifacts/evaluation',
             'output_root': 'artifacts/training', 'hidden_size': 8, 'epochs': 2, 'patience': 2, 'top_k': 1}
    canonical = lambda value: json.dumps(value, sort_keys=True, allow_nan=False, ensure_ascii=False, separators=(',', ':'))
    if any(canonical(settings.get(k)) != canonical(v) for k, v in bound.items()):
        raise ValueError('training settings outside smoke envelope')
    required = ARTIFACTS | {'manifest.json', 'manifest.sha256', 'runtime.json', 'v2-training-lineage.json'} | {
        f'checkpoints/seed-{s}.pt' for s in seeds}
    if type(files) is not dict or set(files) != required:
        raise ValueError('training artifact membership mismatch')
    if (any(type(v) is not bytes or not 0 < len(v) <= 1_000_000 for v in files.values())
            or sum(map(len, files.values())) > 4_000_000):
        raise ValueError('training artifact byte budget exceeded')
    manifest = _json(files['manifest.json'])
    if files['manifest.sha256'] != (_sha(files['manifest.json']) + '  manifest.json\n').encode():
        raise ValueError('training manifest checksum mismatch')
    metadata, metrics = _json(files['dataset-metadata.json']), _json(files['metrics.json'])
    matching_selection_rules(manifest, metrics)
    dataset = verify_training_dataset(files['dataset.npz'], metadata, contexts, candidates, labels,
        generation_hash=generation_hash, evaluation_hash=evaluation_hash, check_deadline=check_deadline)
    selection = verify_checkpoint_selection(files['accepted-model.onnx'], files['accepted-model.pt'],
        {s: files[f'checkpoints/seed-{s}.pt'] for s in seeds}, metrics, contexts, candidates, labels,
        seeds=seeds, check_deadline=check_deadline)
    expected_manifest = {'schema_version': '1.0.0', 'trainer_version': 'step08.1', 'experiment_id': campaign,
        'config_hash': _sha((canonical(settings)+'\n').encode()), 'dataset_hash': dataset['dataset_sha256'],
        'source_hash': source_hash, 'accepted_seed': selection['accepted_seed'],
        'artifacts': {name: {'sha256': _sha(files[name]), 'bytes': len(files[name])} for name in ARTIFACTS},
        'observational_runtime_artifact': 'runtime.json'}
    if 'selection_rule_version' in metrics:
        expected_manifest['selection_rule_version'] = metrics['selection_rule_version']
    if canonical(manifest) != canonical(expected_manifest):
        raise ValueError('training manifest differs from checked artifacts and host settings')
    receipt = _json(files['v2-training-lineage.json'])
    expected_receipt = {'schema_version': '2.0.0', 'stage': 'training', 'experiment_id': campaign,
        'settings_sha256': settings_hash, 'model_sha256': _sha(files['accepted-model.onnx']),
        'dataset': {k: v for k, v in metadata.items() if k != 'dataset_sha256'},
        'normalization': 'training split only; buffers embedded in accepted-model.onnx'}
    if (set(receipt) != set(expected_receipt) | {'validation'} or
            any(canonical(receipt[k]) != canonical(v) for k, v in expected_receipt.items())):
        raise ValueError('training receipt identity mismatch')
    validation = receipt['validation']
    if (type(validation) is not dict or validation.get('manifest_hash') != _sha(files['manifest.json'])
            or type(validation.get('seeds')) is not int or validation['seeds'] != 3
            or type(validation.get('artifacts')) is not int or validation['artifacts'] != 8):
        raise ValueError('training receipt manifest/seed mismatch')
    check_deadline()
    return {'validator': 'bounded-training-artifacts.1', 'model_sha256': _sha(files['accepted-model.onnx']),
            'manifest_sha256': _sha(files['manifest.json']), 'dataset': dataset, 'selection': selection,
            'optimizer_history_verified': False, 'runtime_measurements_verified': False}
