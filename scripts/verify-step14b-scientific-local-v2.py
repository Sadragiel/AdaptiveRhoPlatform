"""Independent read-only checks of the real six-stage smoke outputs."""
import argparse
import json
from pathlib import Path

import numpy as np
import torch

from adaptive_rho.scientific_local_v2 import ROOT, STAGES, read, verify_snapshot, validate_training_inputs
from adaptive_rho.local_platform import safe_path, sha256_file, sha256_bytes
from adaptive_rho.neural.validate import validate
from adaptive_rho.selection.selector import hard_validate
from adaptive_rho.spectral.evaluator import CurveContext, candidate_increments, exact_evaluate, multiply


def verify_exact_labels(candidates: Path, labels: Path) -> int:
    """Recompute tiny-group labels; not an independent evaluator implementation.

    Deliberately bounded to the local smoke profile, never enumerate large groups.
    Snapshot and shard integrity must be checked by the caller first.
    """
    label_rows = {}
    for entry in read(labels / 'manifest.json')['entries']:
        for line in safe_path(labels, entry['label_path']).read_text().splitlines():
            row = json.loads(line)
            if row['candidate_id'] in label_rows:
                raise ValueError('duplicate exact label')
            label_rows[row['candidate_id']] = row
    if not 0 < len(label_rows) <= 40:
        raise ValueError('exact audit exceeds local smoke row budget')
    count = 0
    for entry in read(candidates / 'manifest.json')['entries']:
        context = read(safe_path(candidates, entry['context_path']))
        curve = CurveContext.from_document(context)
        if not 2 <= curve.q <= 4096 or not 2 <= curve.p <= 4096:
            raise ValueError('exact audit exceeds local smoke group budget')
        for line in safe_path(candidates, entry['candidate_path']).read_text().splitlines():
            candidate = json.loads(line)
            hard_validate(context, candidate, (8,))
            observed = exact_evaluate(curve, candidate_increments(candidate), 8, 4096, 1e-10)
            expected = label_rows.pop(candidate['candidate_id'])['exact_result']
            if observed.get('status') != 'ok' or observed.keys() != expected.keys():
                raise ValueError('exact label status/shape mismatch')
            for key, value in observed.items():
                if isinstance(value, float):
                    np.testing.assert_allclose(value, expected[key], rtol=1e-9, atol=1e-10)
                elif value != expected[key]:
                    raise ValueError(f'exact label mismatch: {key}')
            count += 1
    if label_rows:
        raise ValueError('unmatched exact labels')
    return count


def verify(run_id: str) -> dict:
    import re
    if not re.fullmatch(r'[a-f0-9]{32}', run_id):
        raise ValueError('invalid run ID')
    root = ROOT / 'artifacts/step14b' / f'scientific-v2-{run_id}'
    dependencies, paths, timings, snapshots = [], {}, {}, {}
    config = read(root / 'generation.json')['configuration_hash']
    for stage in STAGES:
        snapshot_bytes = (root / f'{stage}.json').read_bytes()
        snapshot = json.loads(snapshot_bytes)
        snapshots[stage] = snapshot
        if snapshot['stage'] != stage or snapshot['schema_version'] != '2.0.0':
            raise ValueError('stage/version mismatch')
        output = safe_path(root, snapshot['output'])
        verify_snapshot(output, snapshot, dependencies, config)
        dependencies.append({'stage': stage, 'sha256': sha256_bytes(snapshot_bytes)})
        paths[stage] = output
        timings[stage] = snapshot['wall_seconds']
    metadata = validate_training_inputs(paths['generation'], paths['evaluation'])
    checked_labels = verify_exact_labels(paths['generation'], paths['evaluation'])
    model = validate(paths['training'])
    # Never load an untrusted arbitrary checkpoint. Its exact bytes were checked
    # above against this local run's snapshot; weights_only prevents pickle code.
    state = torch.load(paths['training'] / 'accepted-model.pt', map_location='cpu', weights_only=True)['state_dict']
    with np.load(paths['training'] / 'dataset.npz', allow_pickle=False) as dataset:
        selected = dataset['splits'] == 'train'
        steps = torch.from_numpy(dataset['steps'][selected])
        mask = torch.from_numpy(dataset['mask'][selected]).bool()
        context = torch.from_numpy(dataset['context'][selected])
        active = steps[mask]
        expected = {'step_mean': active.mean(0), 'step_scale': active.std(0).clamp_min(1e-6),
                    'context_mean': context.mean(0), 'context_scale': context.std(0).clamp_min(1e-6)}
        for name, value in expected.items():
            torch.testing.assert_close(state[name].reshape(-1), value.reshape(-1), rtol=1e-6, atol=1e-7)
    entry = read(paths['selection'] / 'v2-held-out.json')
    context = read(paths['generation'] / entry['context_path'])
    if context['split'] != 'test' or context['context_id'] not in metadata['split_contexts']['test']:
        raise ValueError('solver context is not held out')
    result = read(paths['execution'] / 'result.json')
    if result['verified'] is not True or result['context_id'] != context['context_id']:
        raise ValueError('solver context/result mismatch')
    curve = CurveContext.from_document(context)
    secret = int(result['discrete_log'])
    target = context['target']
    if not 0 <= secret < curve.q or multiply(curve.generator, secret, curve.p, curve.a) != (int(target['x']), int(target['y'])):
        raise ValueError('independent solver equation check failed')
    reduction = read(paths['reduction'] / 'result.json')
    if reduction['solver_result'] != result or reduction['dependencies'] != dependencies[:-1] or reduction['aws_executed'] is not False:
        raise ValueError('reduction mismatch')
    # Bind the audit receipt to the same immutable snapshots and files checked
    # above. A consumer must compare these hashes, not reread an unbound snapshot.
    for index, stage in enumerate(STAGES):
        if sha256_file(root / f'{stage}.json') != dependencies[index]['sha256']:
            raise ValueError('snapshot changed during audit')
        verify_snapshot(paths[stage], snapshots[stage], dependencies[:index], config)
    return {'stages': 6, 'split_rows': metadata['split_rows'], 'model': model,
            'stage_snapshot_hashes': dependencies,
            'candidate_math_and_exact_labels_checked': checked_labels, 'solver_equation_checked': True,
            'train_only_normalization_verified': True, 'held_out_context': context['context_id'],
            'discrete_log': result['discrete_log'], 'verified': True, 'worker_count': result['worker_count'],
            'stage_wall_seconds': timings, 'aws_executed': False,
            'note': 'Local integration smoke; no speedup/statistical/cross-partition collision claim.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    print(json.dumps(verify(parser.parse_args().run_id), sort_keys=True))
