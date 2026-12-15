import base64
import dataclasses
import json
import pytest
from test_scientific_validator_dispatch_v2 import fixture
from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes
from adaptive_rho.scientific_validator_scope_v2 import scope_hash
from adaptive_rho.scientific_validator_request_v2 import _sha


def encoded():
    scope = fixture()[2]; item = dataclasses.asdict(scope)
    item['settings'] = {s: base64.b64encode(b).decode() for s, b in scope.settings.items()}
    return json.dumps(item, sort_keys=True, separators=(',', ':')).encode()


def test_frozen_saved_scope_roundtrip():
    raw = encoded(); scope = load_scope_bytes(raw, _sha(raw))
    assert scope_hash(scope) == _sha(raw)
    assert scope.settings == fixture()[2].settings


@pytest.mark.parametrize('change', ['hash', 'inventory', 'settings', 'pretty', 'unknown'])
def test_invalid_frozen_scope(change):
    raw = encoded(); item = json.loads(raw)
    if change == 'inventory': del item['images']['execution']
    if change == 'settings': item['settings']['training'] = base64.b64encode(b'changed').decode()
    if change == 'unknown': item['bucket'] = 'untrusted'
    raw = json.dumps(item, sort_keys=True, separators=(',', ':') if change != 'pretty' else None).encode()
    with pytest.raises(ValueError):
        load_scope_bytes(raw, _sha(raw) if change != 'hash' else 'sha256:' + 'd' * 64)


@pytest.mark.parametrize('stage', ['generation', 'evaluation', 'training', 'selection', 'reduction'])
def test_rehashed_foreign_campaign_settings_rejected(stage):
    item = json.loads(encoded())
    settings = json.loads(base64.b64decode(item['settings'][stage]))
    settings['experiment_id'] = 'v2-foreign'
    data = json.dumps(settings).encode()
    item['settings'][stage] = base64.b64encode(data).decode()
    item['settings_hashes'][stage] = _sha(data)
    raw = json.dumps(item, sort_keys=True, separators=(',', ':')).encode()
    with pytest.raises(ValueError, match='campaign mismatch'):
        load_scope_bytes(raw, _sha(raw))


@pytest.mark.parametrize('change', ['configuration', 'environment'])
def test_rehashed_reduction_scope_mismatch_rejected(change):
    item = json.loads(encoded())
    if change == 'configuration':
        item['configuration_hash'] = 'sha256:' + 'e' * 64
    else:
        item['cloud_execution'] = True
    raw = json.dumps(item, sort_keys=True, separators=(',', ':')).encode()
    with pytest.raises(ValueError, match='reduction scope mismatch'):
        load_scope_bytes(raw, _sha(raw))


def test_cloud_scope_requires_consistent_cloud_reduction_settings():
    item = json.loads(encoded())
    item['cloud_execution'] = True
    settings = json.loads(base64.b64decode(item['settings']['reduction']))
    settings['kind'] = 'cloud-two-process-smoke'
    data = json.dumps(settings).encode()
    item['settings']['reduction'] = base64.b64encode(data).decode()
    item['settings_hashes']['reduction'] = _sha(data)
    raw = json.dumps(item, sort_keys=True, separators=(',', ':')).encode()
    assert load_scope_bytes(raw, _sha(raw)).cloud_execution is True


def test_pilot_scope_accepts_reduction_dispatch_with_nested_capsule_campaign():
    item = json.loads(encoded()); item['policy'] = 'pilot-v1'; item['cloud_execution'] = True
    for stage, value in list(item['settings'].items()):
        settings = json.loads(base64.b64decode(value))
        if stage == 'reduction':
            settings = {'schema_version': 'pilot-reduction-dispatch.1',
                        'capsule': {'experiment_id': item['campaign']}}
        else:
            settings['schema_version'] = 'pilot-cloud-capsule.1'
        data = json.dumps(settings, separators=(',', ':')).encode()
        item['settings'][stage] = base64.b64encode(data).decode()
        item['settings_hashes'][stage] = _sha(data)
    raw = json.dumps(item, sort_keys=True, separators=(',', ':')).encode()
    assert load_scope_bytes(raw, _sha(raw)).policy == 'pilot-v1'
