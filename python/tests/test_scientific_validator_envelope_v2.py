import base64
import json
import pytest
from test_scientific_validator_scope_v2 import setup
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.scientific_validator_envelope_v2 import dispatch_envelope


@pytest.mark.parametrize('index', range(6))
def test_envelope_to_real_semantics(index):
    raw, read, scope, proof = setup(index)
    proof_bytes = json.dumps(proof).encode()
    envelope = dict(schema_version='2.0.0', kind='controller-scoped',
        contract_base64=base64.b64encode(raw).decode(), proof_base64=base64.b64encode(proof_bytes).decode(),
        proof_hash=_sha(proof_bytes))
    result = dispatch_envelope(json.dumps(envelope).encode(), read, scope=scope, check_deadline=lambda: None)
    assert result['live_aws_state_checked_by_lambda'] is False
    envelope['proof_hash'] = 'sha256:' + 'd' * 64
    def forbidden(*args): pytest.fail('read on corrupted proof')
    with pytest.raises(ValueError, match='integrity'):
        dispatch_envelope(json.dumps(envelope).encode(), forbidden, scope=scope, check_deadline=lambda: None)
