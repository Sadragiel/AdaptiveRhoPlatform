"""Load exact, deployment-pinned scope bytes. No event-controlled config paths."""
import base64
import json
import re
from adaptive_rho.scientific_validator_dispatch_v2 import ValidatorScope, STAGES
from adaptive_rho.scientific_validator_scope_v2 import scope_hash
from adaptive_rho.scientific_validator_request_v2 import _json, _sha
from adaptive_rho.scientific_manifest_validator_v2 import _hash
from adaptive_rho.scientific_selection_chain_v2 import POLICIES


def load_scope_bytes(raw, expected_hash):
    if type(raw) is not bytes or not 0 < len(raw) <= 131072 or not _hash(expected_hash) or _sha(raw) != expected_hash:
        raise ValueError('frozen scope integrity')
    item = _json(raw)
    if (type(item) is not dict or set(item) != {'campaign','configuration_hash','images','settings',
            'settings_hashes','source_hash','policy','cloud_execution'}
            or type(item['campaign']) is not str or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', item['campaign'])
            or not _hash(item['configuration_hash']) or not _hash(item['source_hash'])
            or item['policy'] not in (*POLICIES, 'pilot-v1') or type(item['cloud_execution']) is not bool):
        raise ValueError('frozen scope shape')
    required = set(STAGES) - {'execution'}
    if (type(item['images']) is not dict or set(item['images']) != set(STAGES)
            or any(not _hash(h) for h in item['images'].values())
            or type(item['settings']) is not dict or set(item['settings']) != required
            or type(item['settings_hashes']) is not dict or set(item['settings_hashes']) != required):
        raise ValueError('frozen scope stage inventory')
    settings = {}
    for stage, encoded in item['settings'].items():
        if type(encoded) is not str:
            raise ValueError('frozen settings encoding')
        data = base64.b64decode(encoded, validate=True)
        if (not 0 < len(data) <= 16384 or base64.b64encode(data).decode() != encoded
                or _sha(data) != item['settings_hashes'][stage]):
            raise ValueError('frozen settings integrity')
        configuration = _json(data)
        campaign = (configuration.get('capsule', {}).get('experiment_id')
                    if item['policy'] == 'pilot-v1' and stage == 'reduction'
                    and type(configuration.get('capsule')) is dict
                    else configuration.get('experiment_id')) if type(configuration) is dict else None
        if type(configuration) is not dict or campaign != item['campaign']:
            raise ValueError('frozen settings campaign mismatch')
        if item['policy'] != 'pilot-v1' and stage == 'reduction' and (
                configuration.get('configuration_hash') != item['configuration_hash']
                or configuration.get('kind') != ('cloud-two-process-smoke'
                    if item['cloud_execution'] else 'local-two-process-smoke')):
            raise ValueError('frozen reduction scope mismatch')
        if item['policy'] == 'pilot-v1':
            schema=configuration.get('schema_version')
            if ((stage == 'reduction' and schema != 'pilot-reduction-dispatch.1') or
                    (stage != 'reduction' and schema != 'pilot-cloud-capsule.1')):
                raise ValueError('frozen pilot capsule mismatch')
        settings[stage] = data
    scope = ValidatorScope(**{**item, 'settings': settings})
    # Fixed ASCII-only schema makes Python/Node canonical serialization identical.
    if (not raw.isascii() or json.dumps(item, sort_keys=True, separators=(',', ':')).encode() != raw
            or scope_hash(scope) != expected_hash):
        raise ValueError('frozen scope noncanonical')
    return scope
