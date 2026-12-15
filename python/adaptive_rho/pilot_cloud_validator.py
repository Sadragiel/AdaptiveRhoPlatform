"""Trusted semantic validation for the pilot route; read-only and bounded."""
from __future__ import annotations
import copy
from adaptive_rho.analysis.profile import profile_hash,validate_profile
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.pilot.conversion import conversion_binding
from adaptive_rho.pilot.cost_contract import check_commissioning_cost
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_validator_request_v2 import _json,_sha
from adaptive_rho.spectral.evaluator import multiply
from adaptive_rho.scientific_semantic_validator_v2 import _prime

def _capsule(raw,campaign):
    item=_json(raw)
    cost=None
    if type(item) is dict and item.get('schema_version')=='pilot-reduction-dispatch.1':
        if set(item)!={'schema_version','capsule','cost_estimate'} or type(item['cost_estimate']) is not dict:
            raise ValueError('invalid pilot reduction validator scope')
        cost=copy.deepcopy(item['cost_estimate']);item=item['capsule']
    if type(item) is not dict or set(item)!={'schema_version','experiment_id','profile','profile_hash','compiled_settings'} or item['schema_version']!='pilot-cloud-capsule.1' or item['experiment_id']!=campaign:
        raise ValueError('invalid pilot validator capsule')
    validate_profile(item['profile'])
    if (profile_hash(item['profile'])!=item['profile_hash'] or
            item['compiled_settings']!=compile_settings(item['profile'],'artifacts/pilot',campaign)):
        raise ValueError('pilot capsule profile mismatch')
    if cost is not None and cost.get('schema_version') == 'pilot-cost-estimate.2':
        check_commissioning_cost(cost, campaign, item['profile_hash'])
    return item,cost

def _receipt(stage,files,capsule):
    raw=files.get('pilot-stage-receipt.json')
    if raw is None:raise ValueError('pilot stage receipt absent')
    receipt=_json(raw);local='selection-r8' if stage=='selection' else stage
    if receipt.get('schema_version')!='pilot-stage-receipt.1' or receipt.get('stage')!=local or receipt.get('profile_hash')!=capsule['profile_hash'] or receipt.get('host_acceptance_required') is not True:
        raise ValueError('pilot stage receipt mismatch')
    expected={p:_sha(b) for p,b in files.items() if p!='pilot-stage-receipt.json'}
    if receipt.get('outputs')!=expected:raise ValueError('pilot stage output inventory mismatch')
    inner=_json(files['manifest.json'])
    if (inner.get('experiment_id')!=capsule['experiment_id'] or
            (stage!='training' and inner.get('complete') is not True) or
            (stage=='training' and ('accepted_seed' not in inner or type(inner.get('artifacts')) is not dict))):
        raise ValueError('pilot inner manifest incomplete')
    return inner

def _integer(value,maximum):
    if type(value) is not str or not value.isascii() or not value.isdigit() or str(int(value))!=value or len(value)>5 or int(value)>maximum:raise ValueError('noncanonical pilot integer')
    return int(value)

def _verify_execution(bundles,capsule):
    generation=bundles['generation']['files'];execution=bundles['execution']['files'];manifest=_json(execution['manifest.json'])
    if manifest.get('schema_version')!='pilot-execution-aggregate.1' or manifest.get('profile_hash')!=capsule['profile_hash'] or manifest.get('shards')!=2 or manifest.get('units')!=88 or manifest.get('complete') is not True:raise ValueError('pilot execution aggregate mismatch')
    primary=_json(execution['prepared/primary/series-plan.json']);ablations=_json(execution['prepared/ablations/series-plan.json'])
    rows=[]
    for shard in (0,1):rows.extend(_json(execution[f'results/pilot-shard-{shard}-results.json']))
    units = {u['unit_id']: ('primary', u) for u in primary}
    for unit in ablations:
        if unit['unit_id'] in units:
            raise ValueError('duplicate pilot unit across series')
        units[unit['unit_id']] = ('ablations', unit)
    if len(primary)!=80 or len(ablations)!=8 or len(rows)!=88 or len({r.get('unit_id') for r in rows})!=88 or {r['unit_id'] for r in rows}!=set(units):raise ValueError('pilot execution unit coverage mismatch')
    generation_manifest=_json(generation['manifest.json']);contexts={}
    for e in generation_manifest['entries']:contexts[e['context_sha256']]=_json(generation[e['context_path']])
    solved=0
    for row in rows:
        family,unit=units[row['unit_id']]
        if any(row.get(k)!=unit[k] for k in ('context_id','r','paired_seed','method','data_role','lineage')):raise ValueError('pilot outcome identity mismatch')
        settings=_json(execution[f'prepared/{family}/{unit["settings_path"]}']);context=contexts[unit['lineage']['context_sha256']]
        prefix='artifacts/pilot-execution/'+family+'/';policy_path=settings['selected_policy_path']
        if not policy_path.startswith(prefix):raise ValueError('pilot policy escaped execution aggregate')
        policy=_json(execution['prepared/'+family+'/'+policy_path.removeprefix(prefix)])
        conversion=conversion_binding(context,policy['walk_configuration']['arithmetic_mode'])
        if policy.get('conversion')!=conversion or row.get('conversion')!=conversion:raise ValueError('pilot conversion receipt mismatch')
        p,q=_integer(context['modulus'],8191),_integer(context['subgroup_order'],8191)
        if p <= 3 or not _prime(p) or not _prime(q):
            raise ValueError('pilot context is not a bounded prime field/subgroup')
        a,b=_integer(context['a'],p-1),_integer(context['b'],p-1)
        if (4*a**3+27*b**2) % p == 0:
            raise ValueError('pilot context uses a singular curve')
        def point(name):
            x,y=_integer(context[name]['x'],p-1),_integer(context[name]['y'],p-1)
            value=(x,y)
            if (y*y-x*x*x-a*x-b) % p or multiply(value,q,p,a) is not None:
                raise ValueError('pilot point is outside the declared subgroup')
            return value
        g,target=point('generator'),point('target')
        if row['status']=='success':
            k=_integer(row.get('discrete_log'),q-1)
            if row.get('verified') is not True or multiply(g,k,p,a)!=target:raise ValueError('pilot kG=Q verification failed')
            solved+=1
        elif row['status'] not in ('timeout','work_limit','error') or row.get('verified') is not False:raise ValueError('invalid pilot unsolved outcome')
    return {'validator':'pilot-execution.1','units':88,'independently_solved':solved,'validation_scalar_used':False}

def verify_pilot_chain(refs,read,*,stage,campaign,configuration_hash,images,capsule_bytes,
                       check_accepted,check_execution,check_deadline):
    capsule,cost=_capsule(capsule_bytes,campaign);check_deadline()
    required={
      'generation':frozenset(('manifest.json','pilot-stage-receipt.json')),
      'evaluation':frozenset(('manifest.json','pilot-stage-receipt.json')),
      'training':frozenset(('manifest.json','accepted-model.onnx','dataset-metadata.json','pilot-stage-receipt.json')),
      'selection':frozenset(('manifest.json','pilot-stage-receipt.json')),
      'execution':frozenset(('manifest.json','execution-attempts.json','pilot-execution-index.json')),
      'reduction':frozenset(('manifest.json','report.json'))}
    bundles=load_stage_chain(refs,read,campaign=campaign,configuration_hash=configuration_hash,images=images,
      check_accepted=check_accepted,check_deadline=check_deadline,max_files=4096,max_file_bytes=128*1024*1024,
      max_total_bytes=128*1024*1024,required_files=required)
    files=bundles[stage]['files']
    if stage in ('generation','evaluation','training','selection'):
        inner=_receipt(stage,files,capsule)
        expected_candidates=capsule['profile']['context_count']*len(capsule['profile']['r_values'])*capsule['profile']['pool_size_per_context_per_r']
        if stage=='generation' and (inner.get('generator_version')!='pilot-contexts.1' or inner.get('candidate_rows')!=expected_candidates):raise ValueError('pilot generation mismatch')
        if stage=='evaluation' and inner.get('evaluator_version')!='step07.1':raise ValueError('pilot evaluator mismatch')
        if stage=='training' and (inner.get('trainer_version')!='step08.1' or _sha(files['accepted-model.onnx'])!=inner.get('artifacts',{}).get('accepted-model.onnx',{}).get('sha256')):raise ValueError('pilot training mismatch')
        if stage=='selection' and (inner.get('selector_version')!='step09.1' or len(inner.get('entries',[]))!=8):raise ValueError('pilot selection mismatch')
        result={'validator':'pilot-upstream.1','stage':stage,'profile_hash':capsule['profile_hash']}
    elif stage=='execution':
        check_execution(refs[-1],copy.deepcopy(files))
        result=_verify_execution(bundles,capsule)
    else:
        report=_json(files['report.json']);inner=_json(files['manifest.json'])
        if (report.get('schema_version')!='pilot-result-bundle.1' or report.get('data_role')!='pilot_holdout'
                or report.get('resource_report',{}).get('billing_verified') is not False
                or cost is None or report.get('resource_report',{}).get('reserved_estimate')!=cost
                or inner.get('schema_version')!='pilot-result-manifest.1' or inner.get('acceptance_required') is not True
                or inner.get('report_sha256')!=_sha(files['report.json'])):raise ValueError('pilot reduction mismatch')
        result={'validator':'pilot-reduction.1','units':inner.get('primary_units',0)+inner.get('ablation_units',0),'independently_solved':inner.get('independently_solved')}
    check_accepted(copy.deepcopy(refs[:-1]));check_deadline();return result
