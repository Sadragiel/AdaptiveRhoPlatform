from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from adaptive_rho.selection_rules import (CURRENT_SELECTION_RULE, LEGACY_SELECTION_RULE,
    validation_selection_key, selection_rule, matching_selection_rules, select_accepted_seed)
from adaptive_rho.numeric_validation import parity_error
from adaptive_rho.neural.train import TrainingSettings, evaluation_metrics
from adaptive_rho.selection.selector import SelectorSettings, preserve_ties, normalize, select_context

ROOT = Path(__file__).resolve().parents[2]
BAD = (float('nan'), float('inf'), float('-inf'))


def test_historical_and_current_seed_rules_are_distinct():
    results = {'17': {'validation': {'mean_regret': .1, 'spearman': -.2, 'rmse': .1}},
               '29': {'validation': {'mean_regret': .1, 'spearman': 0., 'rmse': .1}}}
    assert select_accepted_seed((17, 29), results, LEGACY_SELECTION_RULE) == 17
    assert select_accepted_seed((17, 29), results, CURRENT_SELECTION_RULE) == 29
    assert selection_rule({}) == LEGACY_SELECTION_RULE
    assert matching_selection_rules({}, {}) == LEGACY_SELECTION_RULE
    assert matching_selection_rules({'selection_rule_version': CURRENT_SELECTION_RULE},
                                    {'selection_rule_version': CURRENT_SELECTION_RULE}) == CURRENT_SELECTION_RULE


@pytest.mark.parametrize('manifest,metrics', [
    ({}, {'selection_rule_version': CURRENT_SELECTION_RULE}),
    ({'selection_rule_version': LEGACY_SELECTION_RULE}, {'selection_rule_version': CURRENT_SELECTION_RULE}),
    ({'selection_rule_version': 'unknown'}, {'selection_rule_version': 'unknown'}),
    ({'selection_rule_version': None}, {'selection_rule_version': None}),
])
def test_reject_unknown_or_mismatched_rules(manifest, metrics):
    with pytest.raises(ValueError):
        matching_selection_rules(manifest, metrics)


@pytest.mark.parametrize('bad', BAD)
@pytest.mark.parametrize('field', ['mean_regret', 'spearman', 'rmse'])
@pytest.mark.parametrize('rule', [CURRENT_SELECTION_RULE, LEGACY_SELECTION_RULE])
def test_reject_nonfinite_selection_metrics(bad, field, rule):
    metrics = {'mean_regret': .1, 'spearman': 0., 'rmse': .2, field: bad}
    with pytest.raises(ValueError):
        validation_selection_key(metrics, rule)


@pytest.mark.parametrize('bad', BAD)
@pytest.mark.parametrize('field', ['learning_rate','weight_decay','ranking_weight','ranking_temperature','onnx_tolerance', 'epochs'])
def test_training_parameters_must_be_finite(bad, field):
    settings = TrainingSettings.load(ROOT/'configs/neural/step08-calibration.json')
    with pytest.raises(ValueError):
        replace(settings, **{field: bad}).validate()


@pytest.mark.parametrize('bad', BAD)
@pytest.mark.parametrize('field', ['tie_tolerance','confidence_half_width','sample_repeats','probe_steps'])
def test_selector_parameters_must_be_finite(bad, field):
    settings = SelectorSettings.load(ROOT/'configs/selection/step09-smoke.json')
    with pytest.raises(ValueError):
        replace(settings, **{field: bad}).validate()


@pytest.mark.parametrize('bad', BAD)
def test_weights_must_be_finite(bad):
    settings = SelectorSettings.load(ROOT/'configs/selection/step09-smoke.json')
    with pytest.raises(ValueError):
        replace(settings, weights={**settings.weights, 'spectral':bad}).validate()


@pytest.mark.parametrize('bad', BAD)
def test_parity_rejects_nonfinite_values_and_tolerance(bad):
    for expected, actual, tolerance in (([0.], [bad], 1e-5), ([bad], [0.], 1e-5), ([0.], [0.], bad)):
        with pytest.raises(ValueError):
            parity_error(expected, actual, tolerance)


def test_parity_rejects_broadcasting_and_overflow():
    with pytest.raises(ValueError, match='shape'):
        parity_error([1.], [[1.]], 1e-5)
    with pytest.raises(ValueError, match='finite'):
        parity_error([-1e308], [1e308], 1e-5)
    assert parity_error([0., 1.], [0., 1.], 0.) == 0.


@pytest.mark.parametrize('bad', BAD)
def test_ranking_rejects_nonfinite_scores_instead_of_empty_shortlist(bad):
    rows = [{'candidate_id':'a','score':bad},{'candidate_id':'b','score':.5}]
    with pytest.raises(ValueError):
        preserve_ties(rows, 'score', 1, 0.)
    with pytest.raises(ValueError):
        normalize(rows, 'score')


@pytest.mark.parametrize('bad', BAD)
def test_evaluation_rejects_nonfinite_predictions(bad):
    with pytest.raises(ValueError):
        evaluation_metrics(np.array([0., 1., 2.]), np.array([0., bad, 1.]), ('g',)*3, 1)


def test_constant_predictions_and_targets_produce_undefined_correlation():
    result = evaluation_metrics(np.array([0., 1., 2.]), np.ones(3), ('g',)*3, 1)
    assert result['spearman'] is None
    result = evaluation_metrics(np.ones(3), np.array([0., 1., 2.]), ('g',)*3, 1)
    assert result['spearman'] is None


@pytest.mark.parametrize('field', ['mean_regret', 'rmse'])
def test_required_metrics_cannot_be_none(field):
    metrics = {'mean_regret':.1, 'spearman':None, 'rmse':.2, field:None}
    with pytest.raises(ValueError):
        validation_selection_key(metrics)


def test_numeric_configuration_values_cannot_be_none():
    training = TrainingSettings.load(ROOT/'configs/neural/step08-calibration.json')
    selection = SelectorSettings.load(ROOT/'configs/selection/step09-smoke.json')
    with pytest.raises(ValueError):
        replace(training, weight_decay=None).validate()
    with pytest.raises(ValueError):
        replace(selection, tie_tolerance=None).validate()


@pytest.mark.parametrize('bad', BAD)
def test_inference_rejected_before_shortlist(monkeypatch, bad):
    from adaptive_rho.selection import selector
    settings = SelectorSettings.load(ROOT/'configs/selection/step09-smoke.json')
    context = {'unused': True}
    candidates = [{'r':r, 'candidate_id':str(r), 'context_id':'ctx','configuration_hash':'h','family':'random'}
                  for r in settings.allowed_r]
    monkeypatch.setattr(selector, 'hard_validate', lambda *args: None)
    monkeypatch.setattr(selector, 'tensors', lambda *args: (None, None, None))
    class Session:
        def run(self, *args):
            return [np.full(len(candidates), bad)]
    with pytest.raises(ValueError, match='finite'):
        select_context(context, candidates, Session(), settings)


@pytest.mark.parametrize('bad', BAD)
@pytest.mark.parametrize('permutation', [False, True])
def test_saved_model_validator_rejects_nonfinite_onnx_output(monkeypatch, bad, permutation):
    import json
    from adaptive_rho.neural import validate as validator
    model_root = ROOT/'artifacts/models/step08-calibration'
    fixture = json.loads((model_root/'onnx-parity-fixture.json').read_text())
    expected = np.asarray(fixture['expected_score'], dtype=np.float32)
    class Session:
        calls = 0
        def run(self, *args):
            self.calls += 1
            return [expected.copy() if permutation and self.calls == 1 else np.full_like(expected, bad)]
    monkeypatch.setattr(validator.ort, 'InferenceSession', lambda *args, **kwargs: Session())
    with pytest.raises(ValueError, match='finite'):
        validator.validate(model_root)


def test_audit_detects_none_policy_change_and_nonfinite_saved_trace(tmp_path):
    import json
    import runpy
    audit = runpy.run_path(str(ROOT/'scripts/audit-numeric-selection-results.py'))['audit']
    saved = tmp_path/'model'
    saved.mkdir()
    metrics = {'accepted_seed':17, 'seed_results': {
        '17': {'validation':{'mean_regret':.1, 'spearman':None, 'rmse':.01}},
        '29': {'validation':{'mean_regret':.1, 'spearman':-1., 'rmse':.2}}}}
    curves = {'17': [
        {'epoch':1,'validation_mean_regret':.1,'validation_spearman':None,'validation_rmse':.01},
        {'epoch':2,'validation_mean_regret':.1,'validation_spearman':-1.,'validation_rmse':.2}]}
    for name, data in [('metrics.json',metrics),('training-curves.json',curves),('trace.json',{'score':float('nan')})]:
        (saved/name).write_text(json.dumps(data))
    original = {p.name:p.read_bytes() for p in saved.iterdir()}
    report = tmp_path/'audit.json'
    audit(saved, report)
    result=json.loads(report.read_text())['summary']
    assert result['changed_seed_eligibility']==1
    assert result['changed_checkpoint_or_stopping_traces']==1
    assert result['nonfinite_json_fields']==1
    assert result['errors']==0
    assert original=={p.name:p.read_bytes() for p in saved.iterdir()}
