import pytest
from adaptive_rho.local_platform import atomic_json
from adaptive_rho.scientific_reduction_worker_v2 import run
from adaptive_rho.scientific_reduction_worker_v2 import build_report
from test_scientific_semantic_validator_v2 import fixture, CAMPAIGN, HASH


@pytest.mark.parametrize('cloud', [False, True])
def test_environment_preserved_without_billing_claim(cloud):
    context, result = fixture()
    result['aws_executed'] = cloud
    settings = {'kind': 'cloud-two-process-smoke' if cloud else 'local-two-process-smoke',
                'experiment_id': CAMPAIGN, 'configuration_hash': HASH}
    report = build_report(settings, context, result, HASH)
    assert report['aws_executed'] is cloud
    assert report['billing_usd'] is None
    assert report['discrete_log'] == '3'
    assert 'no speedup' in report['note']


@pytest.mark.parametrize('flag', [False, 1, None])
def test_local_or_untyped_result_cannot_be_relabelled_as_cloud(flag):
    context, result = fixture()
    result['aws_executed'] = flag
    with pytest.raises(ValueError):
        build_report({'kind': 'cloud-two-process-smoke', 'experiment_id': CAMPAIGN,
                      'configuration_hash': HASH}, context, result, HASH)


def test_forged_cloud_solution_rejected():
    context, result = fixture()
    result['aws_executed'] = True
    result['solver_results'][0]['discrete_log'] = '4'
    with pytest.raises(ValueError):
        build_report({'kind': 'cloud-two-process-smoke', 'experiment_id': CAMPAIGN,
                      'configuration_hash': HASH}, context, result, HASH)


@pytest.mark.parametrize('override', [{'kind': 'dissertation'}, {'configuration_hash': 'bad'}, {'extra': True}, {'experiment_id': '../escape'}])
def test_invalid_reduction_profile_never_accesses_sources(tmp_path, override):
    settings = {'schema_version': '2.0.0', 'experiment_id': 'v2-test',
                'configuration_hash': 'sha256:' + 'a' * 64, 'kind': 'local-two-process-smoke'}
    settings.update(override)
    config = tmp_path / 'config.json'
    atomic_json(config, settings)
    with pytest.raises(ValueError, match='settings'):
        run(tmp_path, config)
    assert not (tmp_path / 'reduction-started').exists()
