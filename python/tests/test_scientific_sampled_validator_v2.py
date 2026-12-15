import pytest
import json
from pathlib import Path
from test_scientific_generation_validator_v2 import fixture
from test_scientific_spectral_validator_v2 import inputs
from adaptive_rho.scientific_sampled_validator_v2 import verify_sampled_label
from adaptive_rho.scientific_sampled_validator_v2 import verify_evaluation_group


def verify(context, candidate, label, seed=2026090507):
    return verify_sampled_label(context, candidate, label, root_seed=seed, check_deadline=lambda: None)


def test_saved_sampled_metrics():
    assert verify(*inputs())['repeats_checked'] == 2


@pytest.mark.parametrize('field,value', [('sampled_spectral_gap_mean', .9), ('sampled_spectral_gap_std', -1),
    ('sampled_spectral_gap_ci95_half_width', float('nan')), ('repeat_count', True), ('fidelity_level', 1), ('failures', [{}])])
def test_forged_aggregate(field, value):
    c, candidate, label = inputs()
    label['sampled_estimates'][0][field] = value
    with pytest.raises(ValueError):
        verify(c, candidate, label)


@pytest.mark.parametrize('field,value', [('seed', '1'), ('repeat', True), ('spectral_gap', .1),
    ('normalized_row_entropy', float('inf')), ('short_return_probability_3', .5)])
def test_forged_repeat(field, value):
    c, candidate, label = inputs()
    label['sampled_estimates'][0]['repeat_estimates'][0][field] = value
    with pytest.raises(ValueError):
        verify(c, candidate, label)


def test_wrong_trusted_seed():
    with pytest.raises(ValueError):
        verify(*inputs(), seed=123)


def partial_inputs():
    manifest, files = fixture()
    entry = manifest['entries'][1]
    return (json.loads(files[entry['context_path']]), json.loads(files[entry['candidate_path']].splitlines()[0]),
            json.loads((Path(__file__).parent / 'fixtures/scientific-partial-label-v2.json').read_text()))


def test_real_partial_failure_is_preserved():
    c, candidate, label = partial_inputs()
    assert verify(c, candidate, label)['repeats_checked'] == 4
    assert label['sampled_estimates'][0]['status'] == 'partial_failure'


@pytest.mark.parametrize('change', [lambda e: e.__setitem__('status', 'ok'),
    lambda e: e['failures'][0].__setitem__('error', 'invented'),
    lambda e: e['failures'][0].__setitem__('seed', '1'),
    lambda e: e.__setitem__('successful_repeats', 2),
    lambda e: e['failures'][0].__setitem__('repeat', 0)])
def test_cannot_hide_or_invent_failures(change):
    c, candidate, label = partial_inputs()
    change(label['sampled_estimates'][0])
    with pytest.raises(ValueError):
        verify(c, candidate, label)


def group_inputs():
    m, files = fixture()
    e = m['entries'][0]
    return (json.loads(files[e['context_path']]), [json.loads(v) for v in files[e['candidate_path']].splitlines()],
            [json.loads((Path(__file__).parent / f'fixtures/scientific-evaluation-group-v2/label-{i}.json').read_text()) for i in range(4)])


def group_verify(c, candidates, labels):
    return verify_evaluation_group(c, candidates, labels, root_seed=2026090507,
                                   confidence_half_width=.01, check_deadline=lambda: None)


def test_complete_saved_group():
    assert group_verify(*group_inputs())['labels_checked'] == 4


@pytest.mark.parametrize('change', [lambda rows: rows[0].__setitem__('adaptive_stop_reason', 'maximum_fidelity'),
    lambda rows: rows[0]['cheap_features'].__setitem__('alpha_mean_normalized', .99),
    lambda rows: rows[0]['cheap_features'].__setitem__('requires_transition_matrix', 0),
    lambda rows: rows.__setitem__(1, rows[0]),
    lambda rows: rows[0]['cheap_features'].__setitem__('validation_scalar', 'secret')])
def test_group_trace_or_features_tampering(change):
    c, candidates, labels = group_inputs()
    change(labels)
    with pytest.raises(ValueError):
        group_verify(c, candidates, labels)
