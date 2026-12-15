import json
import base64
import pytest
from test_scientific_result_chain_v2 import setup
from test_scientific_generation_chain_v2 import SETTINGS as GENERATION
from test_scientific_evaluation_chain_v2 import SETTINGS as EVALUATION
from test_scientific_training_validator_v2 import fixture as training
from test_scientific_selection_chain_v2 import setup as selection
from adaptive_rho.scientific_validator_dispatch_v2 import ValidatorScope, dispatch_contract, STAGES
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.scientific_validator_wire_v2 import validate_wire


def fixture():
    refs, read, prior, _ = setup(reduction=True)
    args, train_scope = training()
    settings = dict(zip(STAGES[:4], [GENERATION, EVALUATION, args[1], selection()[2]]))
    settings['reduction'] = prior['reduction_settings']
    scope = ValidatorScope(prior['campaign'], prior['configuration_hash'], prior['images'],
        settings, {s: _sha(b) for s, b in settings.items()}, train_scope['source_hash'], 'multi_criteria', False)
    def request(index):
        return dict(schema_version='2.0.0', stage=STAGES[index], experiment_id=scope.campaign,
                    configuration_hash=scope.configuration_hash, refs=refs[:index + 1])
    return refs, read, scope, request


def test_real_six_stage_dispatch_on_saved_graph():
    refs, read, scope, request = fixture(); accepted = []; observed = []
    def check(predecessors):
        assert predecessors == accepted
    def execution(ref, files):
        assert ref == refs[4] and 'result.json' in files
        observed.append('local provenance double')
    results = []
    for i in range(6):
        results.append(dispatch_contract(json.dumps(request(i)).encode(), read, scope=scope,
            check_accepted=check, check_execution=execution, check_deadline=lambda: None))
        accepted.append(refs[i])
    assert len(observed) == 1
    assert results[2]['selection']['accepted_seed'] == 29
    assert results[5]['result']['discrete_log'] == '23'


def test_wire_to_real_dispatch_all_six_stages():
    refs, read, scope, request = fixture(); accepted = []; observations = []
    def check(predecessors):
        assert predecessors == accepted
    def execution(ref, files):
        assert ref == refs[4] and 'result.json' in files
        observations.append('local provenance double')
    def validate(raw, deadline):
        return dispatch_contract(raw, read, scope=scope, check_accepted=check,
                                 check_execution=execution, check_deadline=deadline)
    code = 'sha256:' + 'b' * 64
    for i in range(6):
        raw = json.dumps(request(i), separators=(',', ':')).encode()
        payload = json.dumps(dict(schema_version='2.0.0', request_hash=_sha(raw),
            code_hash=code, deadline=200, contract_base64=base64.b64encode(raw).decode())).encode()
        result = json.loads(validate_wire(payload, code_hash=code, validate_contract=validate,
            now=lambda: 100, check_deadline=lambda: None))
        assert result == dict(schema_version='2.0.0', request_hash=_sha(raw), code_hash=code, verdict='accepted')
        accepted.append(refs[i])
    assert len(observations) == 1


@pytest.mark.parametrize('change', ['foreign', 'extra', 'lineage', 'stage', 'capability'])
def test_invalid_contract_fails_before_reads(change):
    _, _, scope, request = fixture(); item = request(0)
    if change == 'foreign': item['experiment_id'] = 'v2-foreign'
    if change == 'extra': item['bucket'] = 'worker-chosen'
    if change == 'lineage': item['refs'] = []
    if change == 'stage': item['stage'] = 'unknown'
    def read(*args): pytest.fail('object read before validation')
    with pytest.raises(ValueError):
        dispatch_contract(json.dumps(item).encode(), read, scope=scope,
            check_accepted=None if change == 'capability' else lambda refs: None,
            check_execution=None, check_deadline=lambda: None)
