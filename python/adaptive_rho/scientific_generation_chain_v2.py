"""Generation semantics bound to frozen settings and versioned output bytes."""
import copy
import json
from adaptive_rho.scientific_generation_validator_v2 import verify_generation
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_validator_request_v2 import _json, _sha

# CandidateGenerationSettings declaration order, including its version default.
KEYS = ['schema_version','generator_version','experiment_id','root_seed','context_count',
        'minimum_field_bits','maximum_field_bits','context_mode','r_values',
        'pool_size_per_context_per_r','families','reject_inverse_pairs','short_cycle_bound','output_root']


def verify_generation_chain(refs,read,settings_bytes,*,campaign,configuration_hash,
                            images,settings_hash,check_accepted,check_deadline):
    check_deadline()
    if type(refs) not in (list,tuple) or len(refs)!=1:
        raise ValueError('generation must not have predecessors')
    refs=copy.deepcopy(refs)
    if type(settings_bytes) is not bytes or not 0<len(settings_bytes)<=16384 or _sha(settings_bytes)!=settings_hash:
        raise ValueError('generation settings integrity mismatch')
    settings=_json(settings_bytes)
    if type(settings) is not dict or set(settings) not in (set(KEYS),set(KEYS)-{'generator_version'}):
        raise ValueError('generation settings shape mismatch')
    settings.setdefault('generator_version','step06.1')
    fixed={'schema_version':'1.0.0','generator_version':'step06.1','experiment_id':campaign,
           'context_count':10,'minimum_field_bits':9,'maximum_field_bits':11,'context_mode':'mixed',
           'r_values':[8],'pool_size_per_context_per_r':4,'families':['random','structured'],
           'reject_inverse_pairs':True,'short_cycle_bound':0,'output_root':'artifacts/generation'}
    canonical=lambda v:json.dumps(v,sort_keys=True,allow_nan=False,separators=(',',':'))
    if (any(canonical(settings[k])!=canonical(v) for k,v in fixed.items())
            or type(settings['root_seed']) is not int or not 0<=settings['root_seed']<2**64):
        raise ValueError('generation settings outside fixed smoke profile')
    # Fixed ASCII string vocabulary/campaign grammar means no C# HTML/Unicode
    # escaping ambiguity; compact serialization has no trailing newline.
    config_hash=_sha(json.dumps({k:settings[k] for k in KEYS},separators=(',',':'),allow_nan=False).encode())
    bundle=load_stage_chain(refs,read,campaign=campaign,configuration_hash=configuration_hash,
        images=images,check_accepted=check_accepted,check_deadline=check_deadline)['generation']
    files=bundle['files']; manifest=_json(files['manifest.json']); manifest_hash=_sha(files['manifest.json'])
    required={'manifest.json','manifest.sha256','v2-generation-lineage.json'} | {
        f'{folder}/{i:06d}{suffix}' for i in range(10) for folder,suffix in
        [('contexts','.json'),('candidates','.jsonl'),('resume','.complete.json')]}
    if set(files)!=required or files['manifest.sha256']!=(manifest_hash+'  manifest.json\n').encode():
        raise ValueError('generation inventory/checksum mismatch')
    result=verify_generation(manifest,files,campaign=campaign,settings_hash=config_hash,check_deadline=check_deadline)
    for i,entry in enumerate(manifest['entries']):
        marker=_json(files[f'resume/{i:06d}.complete.json'])
        expected={'schema_version':'1.0.0','configuration_hash':config_hash,**entry}
        if (type(marker) is not dict or set(marker)!=set(expected)|{'rejections'}
                or any(canonical(marker[k])!=canonical(v) for k,v in expected.items())):
            raise ValueError('generation resume identity mismatch')
    expected_receipt={'schema_version':'2.0.0','stage':'generation','experiment_id':campaign,
        'settings_sha256':settings_hash,'manifest_sha256':manifest_hash,'candidate_rows':40}
    if canonical(_json(files['v2-generation-lineage.json']))!=canonical(expected_receipt):
        raise ValueError('generation receipt mismatch')
    check_accepted([]); check_deadline()
    return {'validator':'bounded-generation-chain.1','result':result,'configuration_hash':config_hash,
            'manifest_sha256':manifest_hash,'rng_history_verified':False,'rejection_counts_verified':False}
