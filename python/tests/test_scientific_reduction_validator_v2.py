import json
import pytest
from test_scientific_semantic_validator_v2 import fixture, CAMPAIGN, HASH
from adaptive_rho.scientific_reduction_worker_v2 import build_report
from adaptive_rho.scientific_reduction_validator_v2 import verify_reduction
from adaptive_rho.scientific_validator_request_v2 import _sha


def encode(value):
    return json.dumps(value).encode()


def inputs(cloud=False):
    context, aggregate = fixture()
    aggregate['aws_executed'] = cloud
    settings = {'schema_version': '2.0.0', 'experiment_id': CAMPAIGN,
                'configuration_hash': HASH,
                'kind': 'cloud-two-process-smoke' if cloud else 'local-two-process-smoke'}
    data = encode(build_report(settings, context, aggregate, HASH))
    config = encode(settings)
    receipt = {'schema_version': '2.0.0', 'stage': 'reduction', 'experiment_id': CAMPAIGN,
               'settings_sha256': _sha(config), 'result_sha256': _sha(data), 'solver_equation_verified': True}
    return [data, encode(receipt), config, context, aggregate], dict(campaign=CAMPAIGN,
        configuration_hash=HASH, settings_hash=_sha(config), model_hash=HASH,
        cloud_execution_accepted=cloud, check_deadline=lambda: None)


@pytest.mark.parametrize('cloud', [False, True])
def test_producer_report_against_trusted_inputs(cloud):
    args, kwargs = inputs(cloud)
    result = verify_reduction(*args, **kwargs)
    assert result['discrete_log'] == '3'
    assert result['aws_executed'] is cloud
    assert result['billing_verified'] is False


@pytest.mark.parametrize('field,value', [('billing_usd', 0), ('solver_equation_verified', 1),
    ('discrete_log', '4'), ('model_sha256', 'sha256:'+'b'*64), ('note', 'Speedup proven'),
    ('aws_executed', 0), ('extra', 'field')])
def test_tampered_report_even_with_rehashed_receipt(field, value):
    args, kwargs = inputs()
    report = json.loads(args[0]); report[field] = value; args[0] = encode(report)
    receipt = json.loads(args[1]); receipt['result_sha256'] = _sha(args[0]); args[1] = encode(receipt)
    with pytest.raises(ValueError): verify_reduction(*args, **kwargs)


def test_cloud_flag_is_not_cloud_provenance():
    args, kwargs = inputs(True); kwargs['cloud_execution_accepted'] = False
    with pytest.raises(ValueError): verify_reduction(*args, **kwargs)


def test_forged_aggregate_equation():
    args, kwargs = inputs(); args[4]['solver_results'][0]['discrete_log'] = '4'
    with pytest.raises(ValueError): verify_reduction(*args, **kwargs)


def test_foreign_settings_and_receipt():
    args, kwargs = inputs(); kwargs['settings_hash'] = HASH
    with pytest.raises(ValueError): verify_reduction(*args, **kwargs)
    args, kwargs = inputs(); receipt = json.loads(args[1]); receipt['solver_equation_verified'] = 1
    args[1] = encode(receipt)
    with pytest.raises(ValueError): verify_reduction(*args, **kwargs)


def test_deadline():
    args, kwargs = inputs()
    def expired(): raise TimeoutError('expired')
    kwargs['check_deadline'] = expired
    with pytest.raises(TimeoutError): verify_reduction(*args, **kwargs)
