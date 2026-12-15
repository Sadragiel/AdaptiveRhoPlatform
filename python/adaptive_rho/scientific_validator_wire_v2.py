"""Bounded wire codec, NOT a deployed Lambda handler or semantic dispatcher.

The host must supply the real six-stage validator and a deployment-owned code
hash. Coordinator authentication and accepted-state fencing remain controller
responsibilities; an event's hash is integrity binding, not authentication.
"""
import base64
import json
import re

from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def validate_wire(payload, *, code_hash, validate_contract, now, check_deadline):
    if type(payload) is not bytes or not 0 < len(payload) <= 90000:
        raise ValueError('wire size')
    event = _json(payload)
    if (type(event) is not dict or set(event) != {'schema_version', 'request_hash',
            'code_hash', 'deadline', 'contract_base64'} or event['schema_version'] != '2.0.0'
            or not isinstance(code_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', code_hash)
            or event['code_hash'] != code_hash or type(event['deadline']) is not int
            or not isinstance(event['contract_base64'], str)):
        raise ValueError('wire identity')
    contract = base64.b64decode(event['contract_base64'], validate=True)
    if (not 0 < len(contract) <= 65536 or _sha(contract) != event['request_hash']
            or base64.b64encode(contract).decode() != event['contract_base64']):
        raise ValueError('wire contract integrity')

    def active():
        check_deadline()  # Host Lambda remaining-time margin, independent of event.
        current = now()
        if type(current) is not int or current < 0 or current >= event['deadline']:
            raise ValueError('wire deadline expired')

    active()
    validate_contract(contract, active)  # Must raise on ANY failed semantic check.
    active()
    # Node requires exactly this compact field order; Lambda host must return an
    # object in this order with a serializer producing these bytes (not a JSON string).
    return json.dumps({'schema_version': '2.0.0', 'request_hash': event['request_hash'],
        'code_hash': code_hash, 'verdict': 'accepted'}, separators=(',', ':')).encode()
