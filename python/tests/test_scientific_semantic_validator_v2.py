from copy import deepcopy
import pytest
from adaptive_rho.scientific_semantic_validator_v2 import verify_execution_equation

CAMPAIGN = 'v2-validator-test'
HASH = 'sha256:' + 'a' * 64


def fixture():
    context = {'context_id': 'toy', 'split': 'test', 'modulus': '17', 'a': '2', 'b': '2',
               'subgroup_order': '19', 'generator': {'x': '5', 'y': '1'}, 'target': {'x': '10', 'y': '6'}}
    result = {'schema_version': '2.0.0', 'experiment_id': CAMPAIGN, 'configuration_hash': HASH,
              'walk_configuration_hash': HASH, 'verified': True, 'solver_results': [
                  {'context_id': 'toy', 'experiment_id': CAMPAIGN, 'configuration_hash': HASH,
                   'verified': True, 'discrete_log': '3'} for _ in range(2)]}
    return context, result


def test_independent_known_answer_and_no_input_mutation():
    c, r = fixture()
    before = deepcopy((c, r))
    assert verify_execution_equation(c, r, CAMPAIGN, HASH)['discrete_log'] == '3'
    assert (c, r) == before
    r['solver_results'][1]['verified'] = False
    assert verify_execution_equation(c, r, CAMPAIGN, HASH)['equation_verified']


@pytest.mark.parametrize('field,value', [('modulus', '999999999999999'), ('modulus', '15'),
    ('subgroup_order', '-1'), ('subgroup_order', '13'), ('a', '02'), ('a', 2), ('split', 'train')])
def test_invalid_group_and_unbounded_numbers_refused(field, value):
    c, r = fixture()
    c[field] = value
    with pytest.raises(ValueError):
        verify_execution_equation(c, r, CAMPAIGN, HASH)


@pytest.mark.parametrize('kind', ['wrong_answer', 'noncanonical', 'bool', 'foreign', 'no_solution', 'missing_partition', 'off_curve', 'singular'])
def test_forged_success_is_not_accepted(kind):
    c, r = fixture()
    if kind == 'wrong_answer':
        r['solver_results'][0]['discrete_log'] = '4'
    elif kind == 'noncanonical':
        r['solver_results'][0]['discrete_log'] = '03'
    elif kind == 'bool':
        r['solver_results'][0]['verified'] = 1
    elif kind == 'foreign':
        r['solver_results'][0]['experiment_id'] = 'v2-foreign'
    elif kind == 'no_solution':
        for s in r['solver_results']:
            s['verified'] = False
    elif kind == 'missing_partition':
        r['solver_results'].pop()
    elif kind == 'off_curve':
        c['target']['y'] = '7'
    else:
        c['a'], c['b'] = '0', '0'
    with pytest.raises(ValueError):
        verify_execution_equation(c, r, CAMPAIGN, HASH)
