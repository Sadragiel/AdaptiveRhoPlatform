"""Independent bounded equation validation for one adaptive result; no AWS/I/O.

Integrity/session/fencing acceptance belongs to the trusted collector. This
module neither changes a session nor treats a worker's flag as an equation proof.
"""
import base64
import hashlib
import json

from adaptive_rho.scientific_semantic_validator_v2 import _integer, _prime, _multiply


def _hash(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON field')
        result[key] = value
    return result


def _load(data):
    def invalid(_):
        raise ValueError('nonfinite JSON number')
    return json.loads(data, object_pairs_hook=_object, parse_constant=invalid)


def _file(value):
    if (not isinstance(value, dict) or set(value) != {'base64', 'sha256'}
            or not isinstance(value['base64'], str) or len(value['base64']) > 4 * 1024 * 1024):
        raise ValueError('invalid bounded artifact')
    raw = base64.b64decode(value['base64'], validate=True)
    if (not raw or base64.b64encode(raw).decode() != value['base64']
            or _hash(raw) != value['sha256']):
        raise ValueError('artifact digest mismatch')
    return _load(raw)


def verify_adaptive_equation(input_bytes, result_bytes):
    if (not isinstance(input_bytes, bytes) or not isinstance(result_bytes, bytes)
            or len(input_bytes) > 12 * 1024 * 1024 or len(result_bytes) > 5 * 1024 * 1024):
        raise ValueError('bounded artifacts required')
    bundle, envelope = _load(input_bytes), _load(result_bytes)
    if bundle.get('schema_version') != '14A.1' or envelope.get('schemaVersion') != '14B.adaptive-result.1':
        raise ValueError('unsupported adaptive equation version')
    context = _file(bundle['context'])
    result = _file(envelope['files']['result.json'])
    # Both v1 context modes serialize Weierstrass a,b,x,y. Convertible is a
    # capability label, not Edwards coordinates or proof of Edwards execution.
    if (context.get('schema_version') != '1.0.0'
            or context.get('model_mode') not in ('weierstrass', 'edwards_convertible')
            or context.get('split') not in ('train', 'validation', 'test')
            or result.get('schema_version') != '1.0.0' or result.get('runner_version') != 'step14a.1'
            or result.get('experiment_id') != bundle.get('experiment_id')
            or result.get('configuration_hash') != bundle.get('configuration_hash')
            or any(not isinstance(context.get(k), str) or not context[k]
                   or result.get(k) != context[k] for k in ('context_id', 'curve_id', 'subgroup_id'))
            or type(result.get('verified')) is not bool):
        raise ValueError('adaptive equation identity/regime mismatch')
    p, q = _integer(context.get('modulus'), 4096), _integer(context.get('subgroup_order'), 4096)
    if p <= 3 or not _prime(p) or not _prime(q):
        raise ValueError('requires bounded prime field/subgroup')
    a, b = _integer(context.get('a'), p - 1), _integer(context.get('b'), p - 1)
    if (4 * a ** 3 + 27 * b ** 2) % p == 0:
        raise ValueError('singular curve')

    def point(name):
        value = context.get(name)
        if not isinstance(value, dict) or set(value) != {'x', 'y'}:
            raise ValueError('finite point required')
        x, y = _integer(value['x'], p - 1), _integer(value['y'], p - 1)
        if (y * y - x ** 3 - a * x - b) % p:
            raise ValueError('point off curve')
        return x, y

    generator, target = point('generator'), point('target')
    if _multiply(generator, q, p, a) is not None or _multiply(target, q, p, a) is not None:
        raise ValueError('subgroup membership failed')
    scalar = None
    if result['verified']:
        scalar = _integer(result.get('discrete_log'), q - 1)
        if _multiply(generator, scalar, p, a) != target:
            raise ValueError('discrete logarithm equation failed')
    elif result.get('discrete_log') is not None:
        raise ValueError('unverified result must not claim a scalar')
    return dict(schemaVersion='14B.adaptive-equation.1', inputHash=_hash(input_bytes),
                resultHash=_hash(result_bytes), contextId=context['context_id'],
                datasetSplit=context['split'], regime='bounded-weierstrass-pq4096',
                equationVerified=result['verified'], discreteLog=None if scalar is None else str(scalar))
