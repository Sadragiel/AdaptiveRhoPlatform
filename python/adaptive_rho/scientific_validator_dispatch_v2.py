"""Six-stage semantic dispatcher with host-owned scope, no SDK or writes.

Scope MUST be constructed from trusted frozen campaign configuration, not copied
from the event. Accepted-state and execution provenance checks remain mandatory
injected ports: live checks in the controller, or explicitly named authenticated
immutable-scope checks in the read-only Lambda adapter. No no-op checks allowed.
"""
import copy
from dataclasses import dataclass

from adaptive_rho.scientific_validator_request_v2 import _json
from adaptive_rho.scientific_generation_chain_v2 import verify_generation_chain
from adaptive_rho.scientific_evaluation_chain_v2 import verify_evaluation_chain
from adaptive_rho.scientific_training_chain_v2 import verify_training_chain
from adaptive_rho.scientific_selection_chain_v2 import verify_selection_chain
from adaptive_rho.scientific_result_chain_v2 import verify_result_chain
from adaptive_rho.pilot_cloud_validator import verify_pilot_chain

STAGES = ('generation', 'evaluation', 'training', 'selection', 'execution', 'reduction')


@dataclass(frozen=True)
class ValidatorScope:
    campaign: str
    configuration_hash: str
    images: dict
    settings: dict
    settings_hashes: dict
    source_hash: str
    policy: str
    cloud_execution: bool


def dispatch_contract(raw, read, *, scope, check_accepted, check_execution, check_deadline):
    check_deadline()
    if type(raw) is not bytes or not 0 < len(raw) <= 65536:
        raise ValueError('invalid semantic contract size')
    item = _json(raw)
    if (type(item) is not dict or set(item) != {'schema_version', 'stage', 'experiment_id',
            'configuration_hash', 'refs'} or item['schema_version'] != '2.0.0'
            or item['stage'] not in STAGES or item['experiment_id'] != scope.campaign
            or item['configuration_hash'] != scope.configuration_hash):
        raise ValueError('semantic contract outside host scope')
    scope = copy.deepcopy(scope)
    stage = item['stage']; index = STAGES.index(stage); refs = item['refs']
    if (type(refs) is not list or len(refs) != index + 1 or not callable(check_accepted)
            or not callable(read) or (stage == 'execution' and not callable(check_execution))):
        raise ValueError('missing lineage or trusted host capability')
    # Validate host capability/profile before any object read. Detailed immutable
    # ref, manifest and file checks remain in the shared chain loader.
    if any(s not in scope.images for s in STAGES[:index + 1]):
        raise ValueError('missing host image pin')
    kwargs = dict(campaign=scope.campaign, configuration_hash=scope.configuration_hash,
        images={s: scope.images[s] for s in STAGES[:index + 1]},
        check_accepted=check_accepted, check_deadline=check_deadline)
    if stage != 'execution':
        if stage not in scope.settings or stage not in scope.settings_hashes:
            raise ValueError('missing frozen stage settings')
    if scope.policy == 'pilot-v1':
        # Execution has two shard-specific worker settings, but the trusted
        # semantic capsule is identical and is pinned in the selection scope.
        capsule_stage = stage if stage != 'execution' else 'selection'
        if capsule_stage not in scope.settings:
            raise ValueError('missing frozen pilot capsule')
        return verify_pilot_chain(refs, read, stage=stage,
            campaign=scope.campaign, configuration_hash=scope.configuration_hash,
            images=kwargs['images'], capsule_bytes=scope.settings[capsule_stage],
            check_accepted=check_accepted, check_execution=check_execution,
            check_deadline=check_deadline)
    if index < 4:
        validators = (verify_generation_chain, verify_evaluation_chain,
                      verify_training_chain, verify_selection_chain)
        kwargs['settings_hash'] = scope.settings_hashes[stage]
        if stage == 'training':
            kwargs['source_hash'] = scope.source_hash
        return validators[index](refs, read, scope.settings[stage], **kwargs)
    kwargs.update(policy=scope.policy, cloud_execution=scope.cloud_execution,
                  check_execution=check_execution)
    if stage == 'reduction':
        kwargs.update(reduction_settings=scope.settings[stage],
                      reduction_settings_hash=scope.settings_hashes[stage])
    return verify_result_chain(refs, read, **kwargs)
