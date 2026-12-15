"""Bind execution/reduction equations to accepted selection and model artifacts.

The execution host callback must verify controller-authored attempt membership
and successful STOPPED task observations. No worker flag supplies that proof.
"""
import copy
import json
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain
from adaptive_rho.scientific_semantic_validator_v2 import verify_execution_equation
from adaptive_rho.scientific_reduction_validator_v2 import verify_reduction
from adaptive_rho.scientific_selection_chain_v2 import POLICIES
from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def verify_result_chain(refs, read, *, campaign, configuration_hash, images, policy,
                        cloud_execution, check_accepted, check_deadline,
                        check_execution=None, reduction_settings=None, reduction_settings_hash=None):
    check_deadline()
    if (type(refs) not in (list,tuple) or len(refs) not in (5,6) or policy not in POLICIES
            or type(cloud_execution) is not bool):
        raise ValueError('invalid result-chain scope')
    refs=copy.deepcopy(refs)
    reduction=len(refs)==6
    if not reduction and not callable(check_execution):
        raise ValueError('trusted execution provenance checker required')
    bundles=load_stage_chain(refs,read,campaign=campaign,configuration_hash=configuration_hash,
        images=images,check_accepted=check_accepted,check_deadline=check_deadline)
    generation,selection,execution=[bundles[s]['files'] for s in ('generation','selection','execution')]
    gm=_json(generation['manifest.json']); held=_json(selection['v2-held-out.json'])
    entries=gm.get('entries')
    if (type(entries) is not list or len(entries)!=10 or type(held) is not dict
            or type(held.get('context_index')) is not int or not 0<=held['context_index']<10):
        raise ValueError('invalid accepted context descriptor')
    canonical=lambda v:json.dumps(v,sort_keys=True,allow_nan=False,separators=(',',':'))
    if canonical(held)!=canonical(entries[held['context_index']]):
        raise ValueError('held-out generation binding mismatch')
    path=held['context_path']
    if path not in generation or _sha(generation[path])!=held['context_sha256']:
        raise ValueError('accepted context hash mismatch')
    context=_json(generation[path])
    selected_path=f'context-{held["context_index"]:06d}/selected-configurations/{policy}.json'
    selected=selection[selected_path]; document=_json(selected)
    sm=_json(selection['manifest.json'])
    if (len(sm.get('entries',[]))!=1 or sm['entries'][0]['context_id']!=context['context_id']
            or sm['entries'][0]['selections'][policy]['path']!=selected_path
            or sm['entries'][0]['selections'][policy]['sha256']!=_sha(selected)):
        raise ValueError('accepted policy manifest mismatch')
    aggregate=_json(execution['result.json'])
    if (aggregate.get('aws_executed') is not cloud_execution
            or aggregate.get('walk_configuration_hash')!=document['candidate']['configuration_hash']):
        raise ValueError('execution differs from approved environment/policy')
    equation=verify_execution_equation(context,aggregate,campaign,configuration_hash)
    for solver in aggregate['solver_results']:
        if (solver.get('selected_policy_sha256')!=_sha(selected)
                or solver.get('curve_id')!=context['curve_id'] or solver.get('subgroup_id')!=context['subgroup_id']):
            raise ValueError('solver policy/curve identity mismatch')
    if reduction:
        files=bundles['reduction']['files']
        if set(files)!={'result.json','v2-reduction-lineage.json'}:
            raise ValueError('reduction inventory mismatch')
        result=verify_reduction(files['result.json'],files['v2-reduction-lineage.json'],reduction_settings,
            context,aggregate,campaign=campaign,configuration_hash=configuration_hash,
            settings_hash=reduction_settings_hash,model_hash=_sha(bundles['training']['files']['accepted-model.onnx']),
            cloud_execution_accepted=cloud_execution,check_deadline=check_deadline)
    else:
        # This callback is mandatory even if aws_executed is false. Local test
        # implementations must be explicitly identified as simulations.
        check_execution(copy.deepcopy(refs[-1]),copy.deepcopy(execution))
        result=equation
    check_accepted(copy.deepcopy(refs[:-1])); check_deadline()
    return {'validator':'bounded-result-chain.1','stage':'reduction' if reduction else 'execution',
            'result':result,'selected_policy_sha256':_sha(selected),'logical_metrics_verified':False}
