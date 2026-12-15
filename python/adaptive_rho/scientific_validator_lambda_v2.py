"""AWS RIC entrypoint; deployment-only environment, no event-selected resources.

Scope file is bounded and hash-pinned. No client construction or network at import.
The official RIC returns bytes unchanged; container test must verify its pinned
version. Production permissions restrict invocation to the coordinator.
"""
import json
import os
from pathlib import Path
from adaptive_rho.scientific_validator_handler_v2 import make_handler

_application = None


def build_application():
    import boto3
    from botocore.config import Config
    # Fixed absolute path; packaging must provision a read-only per-campaign file.
    with Path('/app/validator-scope.json').open('rb') as stream:
        scope = stream.read(131073)
    if len(scope) > 131072:
        raise ValueError('scope file exceeds limit')
    client = boto3.client('s3', region_name='us-east-1', config=Config(
        retries={'total_max_attempts': 2, 'mode': 'standard'}, connect_timeout=2,
        read_timeout=4, max_pool_connections=1))
    return make_handler(scope_bytes=scope, scope_hash=os.environ['VALIDATOR_SCOPE_HASH'],
        code_hash=os.environ['VALIDATOR_CODE_HASH'], s3_client=client,
        bucket=os.environ['VALIDATOR_BUCKET'], owner=os.environ['VALIDATOR_BUCKET_OWNER'])


def handler(event, context):
    global _application
    try:
        if type(event) is not dict:
            raise ValueError('invalid event')
        if _application is None:
            _application = build_application()
        payload = json.dumps(event, separators=(',', ':'), allow_nan=False).encode()
        return _application(payload, context)
    except Exception as error:
        if (isinstance(error, RuntimeError)
                and str(error) in {
                    'scientific validation failed [transport]',
                    'scientific validation failed [access-denied]',
                    'scientific validation failed [missing-version]',
                    'scientific validation failed [sdk]',
                    'scientific validation failed [validation]',
                    'scientific validation failed [internal]'}):
            raise error from None
        raise RuntimeError('scientific validation failed') from None
