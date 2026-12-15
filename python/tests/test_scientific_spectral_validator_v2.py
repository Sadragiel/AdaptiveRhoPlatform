import json
from pathlib import Path
import pytest
from test_scientific_generation_validator_v2 import fixture
from adaptive_rho.scientific_spectral_validator_v2 import verify_exact_label


def inputs():
    manifest, files = fixture()
    entry = manifest['entries'][0]
    context = json.loads(files[entry['context_path']])
    candidate = json.loads(files[entry['candidate_path']].splitlines()[0])
    label = json.loads((Path(__file__).parent / 'fixtures/scientific-exact-label-v2.json').read_text())
    return context, candidate, label


def test_real_saved_exact_result():
    verdict = verify_exact_label(*inputs(), check_deadline=lambda: None)
    assert verdict['enumerated_states'] == 227
    assert abs(verdict['exact_spectral_gap'] - 0.7901392862580883) < 1e-8


@pytest.mark.parametrize('field,value', [('exact_spectral_gap', .9), ('exact_spectral_gap', float('nan')),
    ('exact_spectral_gap', True), ('exact_row_imbalance', .9), ('exact_normalized_row_entropy', .9),
    ('exact_short_return_probability_2', .9), ('enumerated_states', True), ('status', 'ok-forged')])
def test_tampered_result(field, value):
    context, candidate, label = inputs()
    label['exact_result'][field] = value
    with pytest.raises(ValueError):
        verify_exact_label(context, candidate, label, check_deadline=lambda: None)


def test_foreign_candidate():
    context, candidate, label = inputs()
    label['candidate_id'] = 'foreign'
    with pytest.raises(ValueError):
        verify_exact_label(context, candidate, label, check_deadline=lambda: None)


def test_deadline_interrupts_enumeration():
    def expired():
        raise TimeoutError('expired')
    with pytest.raises(TimeoutError):
        verify_exact_label(*inputs(), check_deadline=expired)
