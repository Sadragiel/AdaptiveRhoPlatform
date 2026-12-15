"""Read-only replay of local saved training selection decisions.

Only the new report is written. Source snapshots, checkpoints and historical
results are never rewritten or loaded as executable pickle objects.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path


def key(metrics, corrected):
    value = metrics['spearman']
    coefficient = (value if value is not None else -1.0) if corrected else (value or -1.0)
    return (metrics['mean_regret'], -coefficient, metrics['rmse'])


def replay(curve, corrected):
    best, best_epoch, wait = None, None, 0
    trace = []
    for row in curve:
        current = key({'mean_regret': row['validation_mean_regret'],
                       'spearman': row['validation_spearman'],
                       'rmse': row['validation_rmse']}, corrected)
        if best is None or current < best:
            best, best_epoch, wait = current, row['epoch'], 0
        else:
            wait += 1
        trace.append((best_epoch, wait))
    return best_epoch, trace


def audit(root, output):
    errors, files = [], []
    excluded = {'.git', '.venv', 'node_modules', '__pycache__', '.pytest_cache'}
    for base, dirs, names in os.walk(root, onerror=lambda exc: errors.append(str(exc))):
        dirs[:] = [name for name in dirs if name not in excluded
                   and (Path(base) / name).resolve() != output.parent.resolve()]
        for name in names:
            if name in ('training-curves.json', 'metrics.json'):
                files.append(Path(base) / name)
    records, other_metrics, source_files = [], [], []
    for path in sorted(files):
        try:
            raw = path.read_bytes()
            data = json.loads(raw)
            digest = hashlib.sha256(raw).hexdigest()
            source_files.append({'path': str(path.relative_to(root)), 'sha256': digest})
            if path.name == 'training-curves.json':
                if not isinstance(data, dict) or not all(isinstance(v, list) for v in data.values()):
                    raise ValueError('unrecognized training curve schema')
                seeds = []
                for seed, curve in data.items():
                    old, old_trace = replay(curve, False)
                    new, new_trace = replay(curve, True)
                    seeds.append({'seed': seed, 'epochs': len(curve),
                                  'zero_spearman_epochs': [r['epoch'] for r in curve if r['validation_spearman'] == 0.0],
                                  'old_best_epoch': old, 'corrected_best_epoch': new,
                                  'checkpoint_changed': old != new,
                                  'early_stopping_trace_changed': old_trace != new_trace})
                records.append({'kind': 'curves', 'path': str(path.relative_to(root)),
                                'sha256': digest, 'seeds': seeds})
            elif isinstance(data, dict) and 'seed_results' in data and 'accepted_seed' in data:
                results = data['seed_results']
                old_winners = min(key(x['validation'], False) for x in results.values())
                new_winners = min(key(x['validation'], True) for x in results.values())
                old_ids = [s for s, x in results.items() if key(x['validation'], False) == old_winners]
                new_ids = [s for s, x in results.items() if key(x['validation'], True) == new_winners]
                saved = str(data['accepted_seed'])
                records.append({'kind': 'metrics', 'path': str(path.relative_to(root)), 'sha256': digest,
                                'saved_accepted_seed': saved, 'old_eligible_seeds': old_ids,
                                'corrected_eligible_seeds': new_ids,
                                'saved_seed_matches_old_rule': saved in old_ids,
                                'saved_seed_matches_corrected_rule': saved in new_ids,
                                'eligible_seed_set_changed': set(old_ids) != set(new_ids),
                                'zero_spearman_seeds': [s for s, x in results.items() if x['validation']['spearman'] == 0.0],
                                'has_training_curves': path.with_name('training-curves.json').exists()})
            else:
                other_metrics.append(str(path.relative_to(root)))
        except (OSError, ValueError, KeyError, TypeError) as exc:
            errors.append(f'{path}: {exc}')
    curves = [r for r in records if r['kind'] == 'curves']
    metrics = [r for r in records if r['kind'] == 'metrics']
    changes = [r for r in metrics if r['eligible_seed_set_changed'] or not r['saved_seed_matches_corrected_rule']]
    changed_curves = [r for r in curves if any(s['checkpoint_changed'] or s['early_stopping_trace_changed'] for s in r['seeds'])]
    # Verify every inspected input is unchanged at the end of the read-only audit.
    for rec in source_files:
        assert hashlib.sha256((root / rec['path']).read_bytes()).hexdigest() == rec['sha256']
    summary = {'curve_files': len(curves), 'unique_curve_contents': len({r['sha256'] for r in curves}),
               'metric_files': len(metrics), 'unique_metric_contents': len({r['sha256'] for r in metrics}),
               'seed_curves': sum(len(r['seeds']) for r in curves),
               'epochs': sum(s['epochs'] for r in curves for s in r['seeds']),
               'zero_spearman_epochs': sum(len(s['zero_spearman_epochs']) for r in curves for s in r['seeds']),
               'zero_spearman_saved_seeds': sum(len(r['zero_spearman_seeds']) for r in metrics),
               'changed_curve_files': len(changed_curves), 'changed_or_inconsistent_metric_files': len(changes),
               'saved_seed_inconsistent_with_old_rule': sum(not r['saved_seed_matches_old_rule'] for r in metrics),
               'metric_files_without_curves': sum(not r['has_training_curves'] for r in metrics),
               'errors': len(errors), 'all_inspected_inputs_unchanged': True}
    result = {'scope': 'Loose local metrics.json and training-curves.json files in this workspace; excludes virtual environments, dependencies, git internals and compressed/encoded archives. No remote/cloud inspection.',
              'interpretation': 'No effect is established only for the inspected saved artifacts. A changed early-stopping trace requires rerunning from the original data/settings because missing future epochs cannot be reconstructed.',
              'summary': summary, 'records': records, 'other_metric_files': other_metrics,
              'source_files': source_files, 'errors': errors}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(summary))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    audit(args.root.resolve(), args.output.resolve())
