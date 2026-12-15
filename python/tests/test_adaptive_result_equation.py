import base64
import copy
import hashlib
import json
from pathlib import Path
import pytest
from adaptive_rho.adaptive_result_equation import verify_adaptive_equation, _load

ROOT = Path(__file__).resolve().parents[2]


def file(value):
    data = json.dumps(value).encode()
    return dict(base64=base64.b64encode(data).decode(), sha256='sha256:' + hashlib.sha256(data).hexdigest())


def fixture():
    c = json.loads((ROOT / 'artifacts/generated/step06-smoke/contexts/000000.json').read_text())
    r = dict(schema_version='1.0.0', runner_version='step14a.1', experiment_id='fixture',
             configuration_hash='sha256:' + 'a' * 64, verified=True, discrete_log='203',
             **{k: c[k] for k in ('context_id', 'curve_id', 'subgroup_id')})
    return c, r


def verify(c, r):
    bundle = dict(schema_version='14A.1', experiment_id='fixture', configuration_hash='sha256:' + 'a' * 64, context=file(c))
    envelope = dict(schemaVersion='14B.adaptive-result.1', files={'result.json': file(r)})
    return verify_adaptive_equation(json.dumps(bundle).encode(), json.dumps(envelope).encode())


def test_independent_equation_and_honest_no_solution():
    c, r = fixture()
    proof = verify(c, r)
    assert proof['equationVerified'] and proof['discreteLog'] == '203' and proof['datasetSplit'] == 'train'
    r.update(verified=False, discrete_log=None)
    proof = verify(c, r)
    assert proof['equationVerified'] is False and proof['discreteLog'] is None


@pytest.mark.parametrize('key,value', [('discrete_log', '204'), ('discrete_log', '0203'), ('discrete_log', '227'),
                                     ('discrete_log', '-1'), ('verified', 1), ('context_id', 'foreign'),
                                     ('configuration_hash', 'foreign'), ('experiment_id', 'foreign')])
def test_corrupt_result_rejected_after_rehash(key, value):
    c, r = fixture()
    r[key] = value
    with pytest.raises(ValueError):
        verify(c, r)


@pytest.mark.parametrize('key,value', [('modulus', '4099'), ('modulus', '420'), ('subgroup_order', '228'),
                                     ('model_mode', 'edwards'), ('split', 'heldout'), ('a', '-1')])
def test_unsupported_or_corrupt_group_rejected(key, value):
    c, r = fixture()
    c[key] = value
    with pytest.raises(ValueError):
        verify(c, r)


def test_claimed_known_answer_is_not_used_instead_of_equation():
    c, r = fixture()
    c['validation_scalar'] = '204'
    assert verify(c, r)['discreteLog'] == '203'
    r['discrete_log'] = '204'
    with pytest.raises(ValueError, match='equation failed'):
        verify(c, r)


def test_convertible_test_context_still_requires_weierstrass_equation():
    c = json.loads((ROOT / 'artifacts/generated/step06-smoke/contexts/000009.json').read_text())
    assert c['model_mode'] == 'edwards_convertible' and c['split'] == 'test'
    # The accepted v2 held-out fixture rebinds this descriptor to this curve.
    c.update(modulus='433', a='86', b='217', subgroup_order='59',
             full_curve_order='472', cofactor='8', generator={'x': '180', 'y': '42'},
             target={'x': '429', 'y': '101'}, validation_scalar='23')
    _, r = fixture()
    r.update(**{k: c[k] for k in ('context_id', 'curve_id', 'subgroup_id')}, discrete_log='23')
    proof = verify(c, r)
    assert proof['equationVerified'] and proof['discreteLog'] == '23'
    assert proof['datasetSplit'] == 'test' and proof['regime'] == 'bounded-weierstrass-pq4096'
    r['discrete_log'] = '24'
    with pytest.raises(ValueError, match='equation failed'):
        verify(c, r)
    c['model_mode'] = 'edwards'
    with pytest.raises(ValueError, match='identity/regime'):
        verify(c, r)


def test_curve_membership_and_unverified_scalar():
    c, r = fixture()
    c['target']['x'] = '0'
    with pytest.raises(ValueError, match='point off curve'):
        verify(c, r)
    c, r = fixture()
    r['verified'] = False
    with pytest.raises(ValueError):
        verify(c, r)


@pytest.mark.parametrize('payload', ['{"x":1,"x":2}', '{"x":NaN}', '{"x":Infinity}'])
def test_ambiguous_json_rejected(payload):
    with pytest.raises(ValueError):
        _load(payload)
