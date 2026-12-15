from copy import deepcopy
import hashlib
import json
import pytest
from adaptive_rho.scientific_validator_request_v2 import validate_execution_request
from test_scientific_semantic_validator_v2 import fixture, CAMPAIGN, HASH


def setup():
    objects, calls = {}, []
    c, r = fixture()
    request = {'schema_version': '2.0.0', 'stage': 'execution', 'experiment_id': CAMPAIGN, 'configuration_hash': HASH}
    for name, stage, document in [('context', 'generation', c), ('aggregate', 'execution', r)]:
        data = json.dumps(document).encode()
        digest = hashlib.sha256(data).hexdigest()
        key = f'jobs/v2/{stage}/{CAMPAIGN}/{HASH[7:]}/objects/{digest}'
        objects[key] = data
        request[name] = {'key': key, 'version_id': 'v1', 'bytes': len(data), 'sha256': 'sha256:' + digest}
    def read(key, version, maximum):
        calls.append((key, version, maximum))
        return objects[key]
    def run():
        return validate_execution_request(request, read, campaign=CAMPAIGN, configuration_hash=HASH)
    return request, objects, calls, run


def test_pinned_reads_and_bound_deterministic_verdict():
    req, _, calls, run = setup()
    saved = deepcopy(req)
    result = run()
    assert result['result']['discrete_log'] == '3'
    assert len(calls) == 2 and all(v == 'v1' for _, v, _ in calls)
    assert result == run() and req == saved


@pytest.mark.parametrize('kind', ['bucket', 'foreign', 'stage', 'path', 'latest', 'budget', 'boolean_size'])
def test_invalid_request_never_reads(kind):
    req, _, calls, run = setup()
    if kind == 'bucket':
        req['bucket'] = 'attacker'
    elif kind == 'foreign':
        req['experiment_id'] = 'v2-other'
    elif kind == 'stage':
        req['stage'] = 'training'
    elif kind == 'path':
        req['aggregate']['key'] = '../escape'
    elif kind == 'latest':
        req['aggregate']['version_id'] = 'null'
    elif kind == 'budget':
        req['aggregate']['bytes'] = 1_000_001
    else:
        req['aggregate']['bytes'] = True
    with pytest.raises(ValueError):
        run()
    assert calls == []


def test_corrupted_bytes_fail_before_equation():
    req, objects, _, run = setup()
    objects[req['context']['key']] = b'{}'
    with pytest.raises(ValueError, match='integrity'):
        run()


@pytest.mark.parametrize('data', [b'{"a":1,"a":2}', b'{"a":NaN}'])
def test_ambiguous_json_rejected_even_with_matching_hash(data):
    req, objects, _, run = setup()
    digest = hashlib.sha256(data).hexdigest()
    key = req['context']['key'].rsplit('/', 1)[0] + '/' + digest
    req['context'].update(key=key, bytes=len(data), sha256='sha256:' + digest)
    objects[key] = data
    with pytest.raises(ValueError):
        run()
