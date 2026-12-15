"""Immutable controller evidence checks, NOT live DynamoDB/ECS observations.

Host must obtain proof_hash through the authenticated controller request binding,
never from an untrusted worker's self-declared proof. Hashes provide integrity,
not caller authentication. Controller still rechecks/fences live state at commit.
"""
import base64
import dataclasses
import json

from adaptive_rho.scientific_validator_dispatch_v2 import dispatch_contract
from adaptive_rho.scientific_validator_request_v2 import _json, _sha
from adaptive_rho.scientific_manifest_validator_v2 import _hash


def scope_hash(scope):
    value = dataclasses.asdict(scope)
    value['settings'] = {s: base64.b64encode(b).decode() for s, b in value['settings'].items()}
    return _sha(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode())


def dispatch_controller_scoped(raw, read, *, scope, proof_bytes, proof_hash,
                               check_deadline):
    check_deadline()
    if (type(proof_bytes) is not bytes or not 0 < len(proof_bytes) <= 65536
            or not _hash(proof_hash) or _sha(proof_bytes) != proof_hash):
        raise ValueError('controller evidence integrity')
    proof = _json(proof_bytes)
    if type(proof) is not dict or proof.get('schema_version') not in ('2.0.0', '2.1.0'):
        raise ValueError('controller evidence schema')
    compact = proof['schema_version'] == '2.1.0'
    execution_field = 'execution_file_inventory' if compact else 'execution_files'
    if (set(proof) != {'schema_version', 'request_hash', 'scope_hash',
            'snapshot_digest', 'snapshot_revision', execution_field}
            or proof['request_hash'] != _sha(raw)
            or proof['scope_hash'] != scope_hash(scope) or not _hash(proof['snapshot_digest'])
            or type(proof['snapshot_revision']) is not int or not 0 <= proof['snapshot_revision'] < 2**53):
        raise ValueError('controller evidence scope mismatch')
    request = _json(raw)
    if type(request) is not dict or type(request.get('refs')) is not list or not request['refs']:
        raise ValueError('controller evidence missing references')
    refs = request['refs']
    execution = request.get('stage') == 'execution'
    pins = proof[execution_field]
    if compact:
        if (not execution or scope.policy != 'pilot-v1' or type(pins) is not dict
                or set(pins) != {'count', 'sha256'} or type(pins['count']) is not int
                or not 65 <= pins['count'] <= 4096 or not _hash(pins['sha256'])):
            raise ValueError('invalid controller execution inventory')
    elif execution:
        maximum_pins = 4096 if scope.policy == 'pilot-v1' else 64
        if (type(pins) is not dict or not 1 <= len(pins) <= maximum_pins
                or any(type(k) is not str or not _hash(v) for k, v in pins.items())):
            raise ValueError('controller execution evidence missing')
    elif pins is not None:
        raise ValueError('unexpected execution evidence')

    def check_immutable_ancestors(predecessors):
        check_deadline()
        if list(predecessors) != refs[:-1]:
            raise ValueError('controller ancestor substitution')

    def check_immutable_execution(ref, files):
        check_deadline()
        if ref != refs[-1]:
            raise ValueError('controller execution artifact substitution')
        if compact:
            if len(files) != pins['count']:
                raise ValueError('controller execution artifact substitution')
            pairs = [(name, _sha(files[name])) for name in sorted(files)]
            inventory = json.dumps(pairs, separators=(',', ':'), ensure_ascii=False).encode()
            if _sha(inventory) != pins['sha256']:
                raise ValueError('controller execution artifact substitution')
        elif {name: _sha(data) for name, data in files.items()} != pins:
            raise ValueError('controller execution artifact substitution')

    result = dispatch_contract(raw, read, scope=scope,
        check_accepted=check_immutable_ancestors, check_execution=check_immutable_execution,
        check_deadline=check_deadline)
    return {'semantic_result': result, 'provenance_mode': 'controller-immutable-scope',
            'controller_proof_hash': proof_hash, 'live_aws_state_checked_by_lambda': False}
