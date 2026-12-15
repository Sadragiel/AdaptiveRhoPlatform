"""Raw-byte Lambda application handler; runtime/SDK factory are separate.

Deployment supplies pinned scope bytes/hash, code hash, bucket and owner. Request
cannot choose these. Caller authentication is enforced by Lambda IAM, not hashes.
No logging of request/artifacts or writes. Runtime must return bytes as raw JSON,
not encode them as a JSON string; retain the wire codec's exact serialization.
"""
import time
from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes
from adaptive_rho.scientific_validator_wire_v2 import validate_wire
from adaptive_rho.scientific_validator_envelope_v2 import dispatch_envelope


def _safe_failure_code(error):
    """Return a bounded code; never include SDK text, keys, tokens or payloads."""
    name = type(error).__name__
    if isinstance(error, TimeoutError) or name in {
            'ConnectTimeoutError', 'ReadTimeoutError', 'EndpointConnectionError',
            'ConnectionClosedError'}:
        return 'transport'
    response = getattr(error, 'response', None)
    code = response.get('Error', {}).get('Code') if isinstance(response, dict) else None
    if code in {'AccessDenied', 'AccessDeniedException', 'InvalidAccessKeyId',
                'SignatureDoesNotMatch'}:
        return 'access-denied'
    if code in {'NoSuchKey', 'NoSuchVersion', 'NotFound', '404'}:
        return 'missing-version'
    if code in {'SlowDown', 'InternalError', 'ServiceUnavailable', 'RequestTimeout',
                'RequestTimeoutException', '500', '503'}:
        return 'transport'
    if name in {'ClientError', 'BotoCoreError'}:
        return 'sdk'
    if isinstance(error, ValueError):
        return 'validation'
    return 'internal'
from adaptive_rho.scientific_validator_s3_v2 import versioned_reader


def make_handler(*, scope_bytes, scope_hash, code_hash, s3_client, bucket, owner,
                 now=lambda: int(time.time())):
    scope = load_scope_bytes(scope_bytes, scope_hash)
    # Check actual SDK configuration, not merely a comment on an injected port.
    config = s3_client.meta.config
    if (config.retries.get('total_max_attempts') != 2
            or type(config.connect_timeout) not in (int, float) or not 0 < config.connect_timeout <= 3
            or type(config.read_timeout) not in (int, float) or not 0 < config.read_timeout <= 5):
        raise ValueError('S3 client must use exactly two attempts and bounded timeouts')

    def handler(payload, context):
        def remaining():
            milliseconds = context.get_remaining_time_in_millis()
            # Leave margin beyond a single bounded S3 call. Native mathematics
            # still requires the configured Lambda hard timeout.
            if type(milliseconds) is not int or milliseconds <= 10000:
                raise TimeoutError('validator remaining-time margin')
        remaining()
        def validate(raw, active):
            read = versioned_reader(s3_client, bucket=bucket, expected_owner=owner,
                                    check_deadline=active, exact_length=False)
            return dispatch_envelope(raw, read, scope=scope, check_deadline=active)
        try:
            return validate_wire(payload, code_hash=code_hash, validate_contract=validate,
                                 now=now, check_deadline=remaining)
        except Exception as error:
            # Runtime may report exception text. Keep object keys, tokens and
            # scientific payloads out of errors/logs. The SDK's single bounded
            # retry is read-only and applies only to exact version-pinned reads.
            raise RuntimeError(
                f'scientific validation failed [{_safe_failure_code(error)}]') from None
    return handler
