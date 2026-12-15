"""Local request boundary for a future trusted Lambda adapter; execution only.

Reader is host-owned and must enforce max_bytes while streaming. No caller can
choose a bucket, executable, validator function or callback token.
"""
import hashlib
import json
import re
from adaptive_rho.scientific_semantic_validator_v2 import verify_execution_equation


def _sha(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def _json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate JSON field')
            result[key] = value
        return result
    def invalid(_):
        raise ValueError('nonfinite JSON')
    return json.loads(data, object_pairs_hook=pairs, parse_constant=invalid)


def validate_execution_request(request, read_version, *, campaign, configuration_hash):
    """Host scope is immutable deployment configuration, not copied from event.

    The coordinator must supply these exact references from verified accepted
    ancestry. This checker alone cannot prove workflow or task-claim provenance.
    """
    if (not isinstance(request, dict) or set(request) != {'schema_version', 'stage', 'experiment_id',
            'configuration_hash', 'context', 'aggregate'} or request['schema_version'] != '2.0.0'
            or request['stage'] != 'execution' or request['experiment_id'] != campaign
            or request['configuration_hash'] != configuration_hash
            or not isinstance(campaign, str) or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', campaign)
            or not isinstance(configuration_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', configuration_hash)):
        raise ValueError('request outside trusted scope')
    for name, stage in [('context', 'generation'), ('aggregate', 'execution')]:
        ref = request[name]
        prefix = f'jobs/v2/{stage}/{campaign}/{configuration_hash[7:]}/objects/'
        if (not isinstance(ref, dict) or set(ref) != {'key', 'version_id', 'sha256', 'bytes'}
                or not isinstance(ref['sha256'], str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', ref['sha256'])
                or ref['key'] != prefix + ref['sha256'][7:]
                or not isinstance(ref['version_id'], str) or not re.fullmatch(r'[!-~]{1,1024}', ref['version_id'])
                or ref['version_id'] == 'null' or type(ref['bytes']) is not int or not 0 < ref['bytes'] <= 1_000_000):
            raise ValueError('invalid immutable object reference')
    documents = {}
    for name in ('context', 'aggregate'):
        ref = request[name]
        data = read_version(ref['key'], ref['version_id'], ref['bytes'])
        if type(data) is not bytes or len(data) != ref['bytes'] or _sha(data) != ref['sha256']:
            raise ValueError('object integrity mismatch')
        documents[name] = _json(data)
    result = verify_execution_equation(documents['context'], documents['aggregate'], campaign, configuration_hash)
    return {'schema_version': '2.0.0', 'stage': 'execution', 'experiment_id': campaign,
            'configuration_hash': configuration_hash,
            'request_sha256': _sha(json.dumps(request, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()),
            'context_sha256': request['context']['sha256'], 'aggregate_sha256': request['aggregate']['sha256'],
            'result': result}
