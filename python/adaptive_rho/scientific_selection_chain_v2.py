"""Selection acceptance using versioned, host-accepted generation/model ancestry.

Policy decisions are replayed, not claimed to be independently implemented.
Timing/decision-trace measurements are authenticated bytes, not verified metrics.
"""
import copy
import json
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_selection_validator_v2 import verify_selection
from adaptive_rho.scientific_validator_request_v2 import _json, _sha

POLICIES = ['random','hand_authored','neural_only','sampled_oracle','exact_oracle','multi_criteria']


def verify_selection_chain(refs, read, settings_bytes, *, campaign, configuration_hash,
                           images, settings_hash, check_accepted, check_deadline):
    check_deadline()
    if type(refs) not in (tuple,list) or len(refs) != 4:
        raise ValueError('selection requires three accepted predecessors')
    refs = copy.deepcopy(refs)
    if type(settings_bytes) is not bytes or not 0 < len(settings_bytes) <= 16384 or _sha(settings_bytes) != settings_hash:
        raise ValueError('selection settings integrity mismatch')
    settings = _json(settings_bytes)
    if type(settings) is not dict or settings.get('experiment_id') != campaign or settings.get('enable_exact_oracle') is not True:
        raise ValueError('selection requires approved six-policy settings')
    canonical = lambda value: json.dumps(value,sort_keys=True,allow_nan=False,ensure_ascii=False,separators=(',',':'))
    bundles = load_stage_chain(refs,read,campaign=campaign,configuration_hash=configuration_hash,
        images=images,check_accepted=check_accepted,check_deadline=check_deadline)
    generation, training, selection = [bundles[s]['files'] for s in ('generation','training','selection')]
    gm = _json(generation['manifest.json'])
    if (gm.get('complete') is not True or gm.get('experiment_id') != campaign
            or type(gm.get('entries')) is not list or len(gm['entries']) != 10):
        raise ValueError('accepted generation manifest mismatch')
    contexts, candidates = [], []
    for i, entry in enumerate(gm['entries']):
        check_deadline()
        if type(entry.get('context_index')) is not int or entry['context_index'] != i:
            raise ValueError('generation context order mismatch')
        for path,digest in [('context_path','context_sha256'),('candidate_path','candidate_sha256')]:
            if entry.get(path) not in generation or _sha(generation[entry[path]]) != entry.get(digest):
                raise ValueError('generation inner hash mismatch')
        context = _json(generation[entry['context_path']])
        rows = [_json(line) for line in generation[entry['candidate_path']].splitlines() if line.strip()]
        if len(rows) != 4 or any(c.get('context_id') != context.get('context_id') for c in rows):
            raise ValueError('candidate context membership mismatch')
        contexts.append(context); candidates.extend(rows)
    held = next((i for i,c in enumerate(contexts) if c['split']=='test'), None)
    if held is None: raise ValueError('missing held-out context')
    prefix = f'context-{held:06d}'
    trace_path = prefix+'/decision-trace.json'
    paths = {p:prefix+'/selected-configurations/'+p+'.json' for p in POLICIES}
    required = {'manifest.json','manifest.sha256','runtime.json','v2-held-out.json','v2-selection-lineage.json',trace_path}|set(paths.values())
    if set(selection) != required: raise ValueError('selection inventory mismatch')
    if canonical(_json(selection['v2-held-out.json'])) != canonical(gm['entries'][held]):
        raise ValueError('held-out descriptor differs from accepted generation')
    documents = {p:_json(selection[path]) for p,path in paths.items()}
    model_hash = _sha(training['accepted-model.onnx'])
    replay = verify_selection(training['accepted-model.onnx'],contexts,candidates,settings,documents,check_deadline=check_deadline)
    selections = {p:{'candidate_id':doc['candidate']['candidate_id'],
        'configuration_hash':doc['candidate']['configuration_hash'],'path':paths[p],'sha256':_sha(selection[paths[p]])}
        for p,doc in documents.items()}
    expected = {'schema_version':'1.0.0','selector_version':'step09.1','experiment_id':campaign,
        'configuration_hash':_sha((canonical(settings)+'\n').encode()),
        'candidate_manifest_hash':_sha(generation['manifest.json']), 'model_manifest_hash':_sha(training['manifest.json']),
        'model_sha256':model_hash,'complete':True,'policies':POLICIES,
        'entries':[{'context_id':contexts[held]['context_id'],'context_index':held,'selections':selections,
                    'trace_path':trace_path,'trace_sha256':_sha(selection[trace_path])}]}
    manifest_hash = _sha(selection['manifest.json'])
    if (canonical(_json(selection['manifest.json'])) != canonical(expected)
            or selection['manifest.sha256'] != (manifest_hash+'  manifest.json\n').encode()):
        raise ValueError('selection manifest differs from replay/accepted inputs')
    receipt = {'schema_version':'2.0.0','stage':'selection','experiment_id':campaign,
        'settings_sha256':settings_hash,'model_sha256':model_hash,
        'validation':{'exact_oracle_enabled':True,'manifest_hash':manifest_hash,'policy_outputs':6,'traces':1}}
    if canonical(_json(selection['v2-selection-lineage.json'])) != canonical(receipt):
        raise ValueError('selection receipt mismatch')
    check_accepted(copy.deepcopy(refs[:3])); check_deadline()
    return {'validator':'bounded-selection-chain.1','replay':replay,'manifest_sha256':manifest_hash,
            'model_sha256':model_hash,'runtime_verified':False,'trace_metrics_verified':False}
