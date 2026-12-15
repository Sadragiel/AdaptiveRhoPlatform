import base64
import json
import pytest
from adaptive_rho.scientific_validator_wire_v2 import validate_wire
from adaptive_rho.scientific_validator_request_v2 import _sha

CODE = 'sha256:' + 'a' * 64
CONTRACT = b'{"stage":"generation"}'


def event():
    return dict(schema_version='2.0.0', request_hash=_sha(CONTRACT), code_hash=CODE,
                deadline=20, contract_base64=base64.b64encode(CONTRACT).decode())


def run(value=None, **kwargs):
    return validate_wire(json.dumps(event() if value is None else value).encode(),
        code_hash=CODE, validate_contract=kwargs.get('validate', lambda raw, check: check()),
        now=kwargs.get('now', lambda: 10), check_deadline=lambda: None)


def test_exact_node_response_format():
    assert run() == ('{"schema_version":"2.0.0","request_hash":"' + _sha(CONTRACT)
                     + '","code_hash":"' + CODE + '","verdict":"accepted"}').encode()


@pytest.mark.parametrize('field,value', [('code_hash', 'wrong'), ('request_hash', 'wrong'),
    ('deadline', True), ('deadline', 10), ('contract_base64', '%%%'), ('schema_version', '1')])
def test_reject_bad_wire(field, value):
    data = event(); data[field] = value
    with pytest.raises(ValueError):
        run(data)


def test_semantic_error_propagates_without_verdict():
    def fail(raw, check):
        assert raw == CONTRACT
        raise ValueError('semantic failure')
    with pytest.raises(ValueError, match='semantic failure'):
        run(validate=fail)


def test_expiry_after_semantic_check():
    times = iter([10, 20])
    with pytest.raises(ValueError, match='expired'):
        run(validate=lambda raw, check: None, now=lambda: next(times))
