"""Bounded spectral-stage acceptance over authenticated generation ancestry.

No evaluation-worker invocation, training, AWS writes or durable acceptance.
The host must authenticate accepted generation and fence the eventual commit.
"""
import copy
import json
import math
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_sampled_validator_v2 import verify_evaluation_group
from adaptive_rho.scientific_dataset_validator_v2 import STEP_NAMES, CONTEXT_NAMES
from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def verify_evaluation_chain(refs, read, settings_bytes, *, campaign, configuration_hash,
                            images, settings_hash, check_accepted, check_deadline):
    check_deadline()
    if type(refs) not in (list, tuple) or len(refs) != 2:
        raise ValueError('evaluation requires accepted generation and proposed evaluation')
    refs = copy.deepcopy(refs)
    if type(settings_bytes) is not bytes or not 0 < len(settings_bytes) <= 16384 or _sha(settings_bytes) != settings_hash:
        raise ValueError('evaluation settings integrity mismatch')
    settings = _json(settings_bytes)
    fixed = {'schema_version':'1.0.0','evaluator_version':'step07.1','experiment_id':campaign,
             'input_root':'artifacts/generation','output_root':'artifacts/evaluation',
             'exact_max_subgroup_order':4096,'sample_counts':[64,128],'repeats':2,'top_k':1,
             'tag_function':'sha256_point_mod_r','tag_mapping':'identity'}
    canonical = lambda v: json.dumps(v,sort_keys=True,allow_nan=False,ensure_ascii=False,separators=(',',':'))
    if (type(settings) is not dict or set(settings) != set(fixed)|{'root_seed','confidence_half_width','numerical_tolerance'}
            or any(canonical(settings[k]) != canonical(v) for k,v in fixed.items())
            or type(settings['root_seed']) is not int or not 0 <= settings['root_seed'] < 2**63):
        raise ValueError('evaluation settings outside fixed smoke profile')
    for key, upper in [('confidence_half_width',1),('numerical_tolerance',1e-3)]:
        value = settings[key]
        if type(value) not in (int,float) or not math.isfinite(value) or not 0 < value < upper:
            raise ValueError('invalid evaluation numerical setting')
    bundles = load_stage_chain(refs,read,campaign=campaign,configuration_hash=configuration_hash,
        images=images,check_accepted=check_accepted,check_deadline=check_deadline)
    generation, evaluation = bundles['generation']['files'], bundles['evaluation']['files']
    gm, em = _json(generation['manifest.json']), _json(evaluation['manifest.json'])
    gh, eh = _sha(generation['manifest.json']), _sha(evaluation['manifest.json'])
    if (gm.get('complete') is not True or gm.get('experiment_id') != campaign
            or type(gm.get('entries')) is not list or len(gm['entries']) != 10):
        raise ValueError('accepted generation manifest mismatch')
    required = {'manifest.json','manifest.sha256','accuracy-stability.json','runtime-benchmark.json','v2-evaluation-lineage.json'} | {
        f'labels/{i:06d}.jsonl' for i in range(10)} | {f'resume/{i:06d}.complete.json' for i in range(10)}
    if set(evaluation) != required or evaluation['manifest.sha256'] != (eh+'  manifest.json\n').encode():
        raise ValueError('evaluation file inventory/checksum mismatch')
    config_hash = _sha((canonical(settings)+'\n').encode())
    expected_entries, splits = [], {s:[] for s in ('train','validation','test')}
    for i,g in enumerate(gm['entries']):
        check_deadline()
        if type(g.get('context_index')) is not int or g['context_index'] != i:
            raise ValueError('generation context order mismatch')
        for path, digest in [('context_path','context_sha256'),('candidate_path','candidate_sha256')]:
            if g.get(path) not in generation or _sha(generation[g[path]]) != g.get(digest):
                raise ValueError('accepted generation inner hash mismatch')
        context = _json(generation[g['context_path']])
        candidates = [_json(line) for line in generation[g['candidate_path']].splitlines() if line.strip()]
        name = f'labels/{i:06d}.jsonl'
        labels = [_json(line) for line in evaluation[name].splitlines() if line.strip()]
        verify_evaluation_group(context,candidates,labels,root_seed=settings['root_seed'],
            confidence_half_width=settings['confidence_half_width'],check_deadline=check_deadline)
        splits[context['split']].append(context['context_id'])
        expected_entries.append({'context_index':i,'label_count':4,'label_path':name,'label_sha256':_sha(evaluation[name])})
        marker = _json(evaluation[f'resume/{i:06d}.complete.json'])
        expected_marker = {**expected_entries[-1], 'configuration_hash':config_hash,
            'input_candidate_sha256':g['candidate_sha256'],'schema_version':'1.0.0'}
        if (type(marker) is not dict or set(marker) != set(expected_marker)|{'timing'}
                or any(canonical(marker[k]) != canonical(v) for k,v in expected_marker.items())):
            raise ValueError('evaluation resume marker identity mismatch')
    expected_manifest = {'schema_version':'1.0.0','evaluator_version':'step07.1','experiment_id':campaign,
        'configuration_hash':config_hash,'input_manifest_hash':gh,
        'complete':True,'completed_contexts':10,'expected_contexts':10,'label_rows':40,'entries':expected_entries,
        'accuracy_stability_sha256':_sha(evaluation['accuracy-stability.json'])}
    if canonical(em) != canonical(expected_manifest):
        raise ValueError('evaluation manifest differs from checked inputs/settings')
    if {s:len(v) for s,v in splits.items()} != {'train':8,'validation':1,'test':1}:
        raise ValueError('evaluation split profile mismatch')
    dataset = {'candidate_manifest_hash':gh,'label_manifest_hash':eh,'rows':40,
        'step_feature_names':STEP_NAMES,'context_feature_names':CONTEXT_NAMES,
        'forbidden_features':['validation_scalar','exact_*','sampled_*','predicted_*'],
        'split_rows':{s:4*len(v) for s,v in splits.items()},'split_contexts':{s:sorted(v) for s,v in splits.items()},
        'replication_policy':'test contexts are loaded but not evaluated until model selection is frozen'}
    expected_receipt = {'schema_version':'2.0.0','stage':'evaluation','experiment_id':campaign,
        'settings_sha256':settings_hash,'input_manifest_sha256':gh,'manifest_sha256':eh,'label_rows':40,'dataset':dataset}
    if canonical(_json(evaluation['v2-evaluation-lineage.json'])) != canonical(expected_receipt):
        raise ValueError('evaluation receipt mismatch')
    check_accepted(copy.deepcopy(refs[:1])); check_deadline()
    return {'validator':'bounded-evaluation-chain.1','labels_checked':40,'contexts_checked':10,
            'manifest_sha256':eh,'runtime_verified':False,'accuracy_summary_verified':False}
