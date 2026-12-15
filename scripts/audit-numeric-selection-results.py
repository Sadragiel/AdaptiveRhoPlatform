"""Read-only numeric audit and historical/current validation-order replay."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path

from adaptive_rho.selection_rules import (CURRENT_SELECTION_RULE, selection_rule,
                                          validation_selection_key)
from adaptive_rho.numeric_validation import parity_error


def nonfinite(value, path='$'):
    if isinstance(value, float) and not math.isfinite(value):
        return [path]
    if isinstance(value, dict):
        return [p for k,v in value.items() for p in nonfinite(v, path+'.'+k)]
    if isinstance(value, list):
        return [p for i,v in enumerate(value) for p in nonfinite(v, f'{path}[{i}]')]
    return []


def replay(rows, rule):
    best, epoch, wait, trace = None, None, 0, []
    for row in rows:
        key=validation_selection_key({'mean_regret':row['validation_mean_regret'],
            'spearman':row['validation_spearman'],'rmse':row['validation_rmse']},rule)
        if best is None or key<best:
            best,epoch,wait=key,row['epoch'],0
        else:
            wait+=1
        trace.append([epoch,wait])
    return trace


def audit(root, output):
    records,errors,inputs=[],[],[]
    ignored={'.git','.venv','node_modules','__pycache__','.pytest_cache',
             'spearman-zero-audit-20261025','finite-selection-audit-20261025'}
    names={'metrics.json','training-curves.json','onnx-parity-fixture.json'}
    for base,dirs,files in os.walk(root,onerror=lambda exc:errors.append(str(exc))):
        dirs[:]=[name for name in dirs if name not in ignored and not name.startswith('pytest-')]
        for name in files:
            p=Path(base)/name
            # Configurations and decision traces are inspected in addition to metrics.
            if p.suffix!='.json' or (name not in names and
                    not ('configs' in p.parts or 'trace' in name or name in ('training.json','selection.json'))):
                continue
            try:
                raw=p.read_bytes();data=json.loads(raw)
                rec={'path':str(p.relative_to(root)),'sha256':hashlib.sha256(raw).hexdigest(),
                     'nonfinite_fields':nonfinite(data),'kind':'numeric-json'}
                inputs.append((p,rec['sha256']))
                if name=='metrics.json' and isinstance(data,dict) and 'seed_results' in data:
                    rule=selection_rule(data)
                    old={s:validation_selection_key(x['validation'],rule) for s,x in data['seed_results'].items()}
                    new={s:validation_selection_key(x['validation'],CURRENT_SELECTION_RULE) for s,x in data['seed_results'].items()}
                    old_ids=[s for s,k in old.items() if k==min(old.values())]
                    new_ids=[s for s,k in new.items() if k==min(new.values())]
                    saved=str(data['accepted_seed'])
                    rec.update(kind='training-metrics',rule=rule,accepted_seed=saved,
                        historical_eligible=old_ids,current_eligible=new_ids,
                        decision_changed=set(old_ids)!=set(new_ids),saved_matches_recorded_rule=saved in old_ids,
                        undefined_spearman_seeds=[s for s,x in data['seed_results'].items() if x['validation']['spearman'] is None])
                elif name=='training-curves.json':
                    m=p.with_name('metrics.json')
                    rule=selection_rule(json.loads(m.read_bytes())) if m.exists() else 'validation-order.1'
                    rec.update(kind='training-curves',seeds=[])
                    for seed,rows in data.items():
                        old,new=replay(rows,rule),replay(rows,CURRENT_SELECTION_RULE)
                        rec['seeds'].append({'seed':seed,'epochs':len(rows),'trace_changed':old!=new,
                            'old_best_epoch':old[-1][0] if old else None,'current_best_epoch':new[-1][0] if new else None,
                            'undefined_spearman_epochs':sum(r['validation_spearman'] is None for r in rows)})
                elif name=='onnx-parity-fixture.json':
                    rec.update(kind='parity-fixture',checked_error=parity_error(data['expected_score'],data['onnx_score'],data['tolerance']))
                records.append(rec)
            except (OSError,ValueError,KeyError,TypeError) as exc:
                errors.append(f'{p}: {exc}')
    for p,digest in inputs:
        assert hashlib.sha256(p.read_bytes()).hexdigest()==digest
    metrics=[r for r in records if r['kind']=='training-metrics']
    curves=[r for r in records if r['kind']=='training-curves']
    summary={'training_metric_files':len(metrics),'unique_training_metrics':len({r['sha256'] for r in metrics}),
        'training_curve_files':len(curves),'unique_training_curves':len({r['sha256'] for r in curves}),
        'epochs':sum(s['epochs'] for r in curves for s in r['seeds']),
        'changed_seed_eligibility':sum(r['decision_changed'] for r in metrics),
        'saved_seed_mismatches':sum(not r['saved_matches_recorded_rule'] for r in metrics),
        'changed_checkpoint_or_stopping_traces':sum(s['trace_changed'] for r in curves for s in r['seeds']),
        'undefined_spearman_saved_seeds':sum(len(r['undefined_spearman_seeds']) for r in metrics),
        'nonfinite_json_fields':sum(len(r['nonfinite_fields']) for r in records),
        'parity_fixtures':sum(r['kind']=='parity-fixture' for r in records),
        'other_numeric_json_files':sum(r['kind']=='numeric-json' for r in records),
        'errors':len(errors),'all_inspected_inputs_unchanged':True}
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps({'scope':'Accessible loose local metrics, curves, parity fixtures, config JSON and named decision traces. Excludes dependencies, temporary tests, audit outputs, compressed/encoded archives and remote stores.',
        'summary':summary,'records':records,'errors':errors},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(summary))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--root',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    audit(args.root.resolve(),args.output.resolve())
