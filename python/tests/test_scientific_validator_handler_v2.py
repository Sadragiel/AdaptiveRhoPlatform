import base64
import io
import json
from types import SimpleNamespace
import pytest
from test_scientific_validator_scope_v2 import setup
from test_scientific_validator_scope_config_v2 import encoded
from adaptive_rho.scientific_validator_handler_v2 import make_handler
from adaptive_rho.scientific_validator_request_v2 import _sha


def fixture(index):
    raw, read, scope, proof = setup(index); proof_bytes = json.dumps(proof).encode()
    envelope = json.dumps(dict(schema_version='2.0.0', kind='controller-scoped',
        contract_base64=base64.b64encode(raw).decode(), proof_base64=base64.b64encode(proof_bytes).decode(),
        proof_hash=_sha(proof_bytes))).encode()
    code = 'sha256:' + 'b' * 64
    wire = json.dumps(dict(schema_version='2.0.0', request_hash=_sha(envelope), code_hash=code,
        deadline=200, contract_base64=base64.b64encode(envelope).decode())).encode()
    class Client:
        calls = 0
        meta = SimpleNamespace(config=SimpleNamespace(retries={'total_max_attempts': 2}, connect_timeout=2, read_timeout=4))
        def get_object(self, **kwargs):
            self.calls += 1
            assert kwargs['Bucket'] == 'test-artifacts' and kwargs['ExpectedBucketOwner'] == '000000000000'
            value = read(kwargs['Key'], kwargs['VersionId'], 1_000_000)
            return dict(Body=io.BytesIO(value), VersionId=kwargs['VersionId'], ContentLength=len(value),
                        ResponseMetadata={'HTTPStatusCode': 200})
    client = Client(); config = encoded()
    params = dict(scope_bytes=config, scope_hash=_sha(config), code_hash=code, s3_client=client,
                  bucket='test-artifacts', owner='000000000000', now=lambda: 100)
    return wire, client, params


@pytest.mark.parametrize('index', range(6))
def test_complete_handler_saved_artifacts(index):
    wire, client, params = fixture(index)
    response = make_handler(**params)(wire, SimpleNamespace(get_remaining_time_in_millis=lambda: 60000))
    assert json.loads(response)['verdict'] == 'accepted'
    assert client.calls > 0


def test_low_remaining_time_never_reads():
    wire, client, params = fixture(0)
    with pytest.raises(TimeoutError):
        make_handler(**params)(wire, SimpleNamespace(get_remaining_time_in_millis=lambda: 10000))
    assert client.calls == 0


def test_unbounded_sdk_retries_rejected():
    _, client, params = fixture(0)
    client.meta.config.retries['total_max_attempts'] = 3
    with pytest.raises(ValueError, match='exactly two attempts'):
        make_handler(**params)


def test_request_error_sanitized():
    _, client, params = fixture(0)
    with pytest.raises(RuntimeError, match=r'^scientific validation failed \[validation\]$'):
        make_handler(**params)(b'private-test-token', SimpleNamespace(get_remaining_time_in_millis=lambda: 60000))
    assert client.calls == 0


def test_transport_error_is_bounded_and_sanitized():
    wire, client, params = fixture(0)
    def fail(**_kwargs):
        raise TimeoutError('private bucket/key/token must not escape')
    client.get_object = fail
    with pytest.raises(RuntimeError, match=r'^scientific validation failed \[transport\]$') as caught:
        make_handler(**params)(wire, SimpleNamespace(get_remaining_time_in_millis=lambda: 60000))
    assert 'private' not in str(caught.value)
