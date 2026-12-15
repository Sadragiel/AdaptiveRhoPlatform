"""Decode controller-authenticated envelope inside the hash-bound wire request.

Only an authenticated coordinator may invoke the production Lambda. No worker
ingress is supported. Proof hash binds bytes, it does not authenticate a caller.
"""
import base64
from adaptive_rho.scientific_validator_request_v2 import _json
from adaptive_rho.scientific_validator_scope_v2 import dispatch_controller_scoped


def dispatch_envelope(raw, read, *, scope, check_deadline):
    check_deadline()
    if type(raw) is not bytes or not 0 < len(raw) <= 65536:
        raise ValueError('scoped envelope size')
    item = _json(raw)
    if (type(item) is not dict or set(item) != {'schema_version', 'kind', 'contract_base64', 'proof_base64', 'proof_hash'}
            or item['schema_version'] != '2.0.0' or item['kind'] != 'controller-scoped'):
        raise ValueError('scoped envelope shape')
    decoded = []
    for name in ('contract_base64', 'proof_base64'):
        if type(item[name]) is not str:
            raise ValueError('scoped envelope encoding')
        value = base64.b64decode(item[name], validate=True)
        if not value or base64.b64encode(value).decode() != item[name]:
            raise ValueError('scoped envelope encoding')
        decoded.append(value)
    return dispatch_controller_scoped(decoded[0], read, scope=scope, proof_bytes=decoded[1],
        proof_hash=item['proof_hash'], check_deadline=check_deadline)
