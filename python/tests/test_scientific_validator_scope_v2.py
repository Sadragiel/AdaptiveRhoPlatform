import json
import pytest
from test_scientific_validator_dispatch_v2 import fixture
from adaptive_rho.scientific_validator_scope_v2 import dispatch_controller_scoped, scope_hash
from adaptive_rho.scientific_validator_request_v2 import _sha


def setup(index):
    refs, read, scope, request = fixture()
    raw = json.dumps(request(index)).encode()
    pins = None
    if index == 4:
        manifest = json.loads(read(refs[4]['key'], refs[4]['version_id'], 262144))
        pins = {f['path']: f['sha256'] for f in manifest['files']}
    proof = dict(schema_version='2.0.0', request_hash=_sha(raw), scope_hash=scope_hash(scope),
                 snapshot_digest='sha256:' + 'c' * 64, snapshot_revision=3, execution_files=pins)
    return raw, read, scope, proof


@pytest.mark.parametrize('index', range(6))
def test_all_stages_under_explicit_immutable_controller_scope(index):
    raw, read, scope, proof = setup(index)
    encoded = json.dumps(proof).encode()
    result = dispatch_controller_scoped(raw, read, scope=scope, proof_bytes=encoded,
        proof_hash=_sha(encoded), check_deadline=lambda: None)
    assert result['live_aws_state_checked_by_lambda'] is False
    assert result['provenance_mode'] == 'controller-immutable-scope'


@pytest.mark.parametrize('field,value', [('request_hash', 'sha256:' + 'd' * 64),
    ('scope_hash', 'sha256:' + 'd' * 64), ('snapshot_revision', True), ('snapshot_digest', 'bad')])
def test_scope_substitution_before_reads(field, value):
    raw, _, scope, proof = setup(0); proof[field] = value
    encoded = json.dumps(proof).encode()
    def read(*args): pytest.fail('unbound scope accessed S3')
    with pytest.raises(ValueError):
        dispatch_controller_scoped(raw, read, scope=scope, proof_bytes=encoded,
            proof_hash=_sha(encoded), check_deadline=lambda: None)


def test_execution_file_substitution_rejected():
    raw, read, scope, proof = setup(4)
    proof['execution_files']['result.json'] = 'sha256:' + 'd' * 64
    encoded = json.dumps(proof).encode()
    with pytest.raises(ValueError, match='artifact substitution'):
        dispatch_controller_scoped(raw, read, scope=scope, proof_bytes=encoded,
            proof_hash=_sha(encoded), check_deadline=lambda: None)


def test_proof_hash_mismatch():
    raw, read, scope, proof = setup(0)
    with pytest.raises(ValueError, match='integrity'):
        dispatch_controller_scoped(raw, read, scope=scope, proof_bytes=json.dumps(proof).encode(),
            proof_hash='sha256:' + 'd' * 64, check_deadline=lambda: None)


@pytest.mark.parametrize('mutation', [None, 'content', 'path', 'count', 'policy', 'stage'])
def test_pilot_execution_inventory_commitment(monkeypatch, mutation):
    from dataclasses import replace

    raw, _, scope, proof = setup(4)
    scope = replace(scope, policy='pilot-v1' if mutation != 'policy' else 'smoke')
    request = json.loads(raw)
    if mutation == 'stage':
        request['stage'] = 'reduction'
    raw = json.dumps(request).encode()
    files = {f'prepared/unit-{i}.json': f'payload-{i}'.encode() for i in range(383)}
    pairs = [(name, _sha(files[name])) for name in sorted(files)]
    proof.pop('execution_files')
    proof.update(schema_version='2.1.0', request_hash=_sha(raw), scope_hash=scope_hash(scope),
                 execution_file_inventory=dict(count=len(files),
                   sha256=_sha(json.dumps(pairs, separators=(',', ':')).encode())))
    if mutation == 'content':
        files['prepared/unit-0.json'] = b'substituted'
    if mutation == 'path':
        files['prepared/unit-X.json'] = files.pop('prepared/unit-0.json')
    if mutation == 'count':
        files.pop('prepared/unit-0.json')
    checked = []

    def dispatch(raw, read, *, scope, check_accepted, check_execution, check_deadline):
        checked.append(True)
        check_accepted(request['refs'][:-1])
        check_execution(request['refs'][-1], dict(reversed(list(files.items()))))
        return 'accepted'

    monkeypatch.setattr('adaptive_rho.scientific_validator_scope_v2.dispatch_contract', dispatch)
    encoded = json.dumps(proof).encode()

    def validate():
        return dispatch_controller_scoped(raw, None, scope=scope, proof_bytes=encoded,
            proof_hash=_sha(encoded), check_deadline=lambda: None)

    if mutation is None:
        assert validate()['semantic_result'] == 'accepted'
    else:
        with pytest.raises(ValueError, match='inventory|substitution'):
            validate()
    assert bool(checked) == (mutation not in ('policy', 'stage'))
