"""Official Python RIC bridge to the pinned Node/.NET host; no event-selected mode.

Production handlers include file-bound and registered controller/gateway/watchdog,
plus completion_handler. verify_handler is offline runtime QA,
with no AWS client construction; it must never be a worker ingress target.
"""
import json
import os
import re
import subprocess
import sys


_REGISTERED_FAILURE_CODES = frozenset((
    'REGISTERED_PROFILE', 'REGISTERED_RUNTIME', 'REGISTERED_DISPATCH',
    'REGISTERED_IDENTITY', 'REGISTERED_EVENT', 'REGISTERED_REGISTRY',
    'REGISTERED_BINDING',
    'WATCHDOG_PRE_REGISTRY', 'WATCHDOG_PRE_SCIENTIFIC_RECONCILIATION',
    'WATCHDOG_PRE_ADAPTIVE_SCAN', 'WATCHDOG_PRE_ADAPTIVE_CORRUPT',
    'WATCHDOG_PRE_ADAPTIVE_ACTIVE', 'WATCHDOG_PRE_ADAPTIVE_PAGINATION',
    'WATCHDOG_PARENT_STOP', 'WATCHDOG_TICK',
    'CONTROLLER_PARENT', 'CONTROLLER_TICK', 'GATEWAY_TICK',
    'CONTROLLER_COLLECT_INBOX', 'CONTROLLER_COLLECT_READ_AUTH', 'CONTROLLER_COLLECT_READ_METADATA',
    'CONTROLLER_COLLECT_READ_TRANSPORT', 'CONTROLLER_COLLECT_READ_OTHER',
    'CONTROLLER_COLLECT_ACCEPTANCE'))
_LAUNCH_FAILURE_CODES = frozenset((
    'LAUNCH_IDENTITY', 'LAUNCH_EVIDENCE', 'LAUNCH_SERVICE_EVIDENCE',
    'LAUNCH_CAPSULE_AUTH', 'LAUNCH_CAPSULE_TRANSPORT',
    'LAUNCH_CAPSULE_METADATA', 'LAUNCH_CAPSULE_BINDING',
    'LAUNCH_CAPSULE_IDENTITY', 'LAUNCH_CAPSULE_OTHER', 'LAUNCH_PARENT',
    'LAUNCH_PREPARATION', 'LAUNCH_CONTROLLER_DEFINITION',
    'LAUNCH_ADMISSION_AUTH', 'LAUNCH_ADMISSION_CONDITION',
    'LAUNCH_ADMISSION_OTHER', 'LAUNCH_REGISTRY', 'LAUNCH_WATCHDOG',
    'LAUNCH_CONTROLLER_START'))


def _child_failure_code(stdout, stderr):
    """Return only an exact allowlisted child code; never forward child text."""
    code = None
    if len(stdout) <= 256:
        try:
            value = json.loads(stdout)
            if (type(value) is dict and list(value) == ['adaptiveHostFailureCode'] and
                    type(value['adaptiveHostFailureCode']) is str):
                encoded = json.dumps(value, separators=(',', ':')).encode() + b'\n'
                marker = value['adaptiveHostFailureCode']
                if encoded == stdout and marker.startswith('ADAPTIVE_HOST_FAILED:'):
                    code = marker.split(':', 1)[1]
        except (UnicodeDecodeError, json.JSONDecodeError):
            pass
    if code is None:
        match = re.fullmatch(rb'ADAPTIVE_HOST_FAILED:([A-Z0-9_]+)\r?\n?', stderr)
        if match:
            code = match.group(1).decode('ascii')
    return code


def _run(mode, packet, seconds):
    payload = json.dumps(packet, separators=(',', ':'), allow_nan=False).encode()
    if len(payload) > 32768:
        raise ValueError('host envelope oversized')
    # Trusted Lambda credentials go to the trusted host only. Its C#/equation
    # subprocess adapters separately strip credentials. Never inherit operator
    # profile files, preload options or event-supplied executable/paths.
    keys = ('PATH', 'HOME', 'TMPDIR', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
            'AWS_SESSION_TOKEN', 'AWS_REGION', 'AWS_LAMBDA_FUNCTION_NAME',
            'AWS_LAMBDA_FUNCTION_VERSION', 'ADAPTIVE_RHO_GATEWAY_SCOPE_HASH', 'ADAPTIVE_RHO_CONTROLLER_SCOPE_HASH',
            'ADAPTIVE_RHO_WATCHDOG_SCOPE_HASH', 'ADAPTIVE_RHO_COMPLETION_PROFILE',
            'ADAPTIVE_RHO_COMPLETION_PROFILE_HASH', 'ADAPTIVE_RHO_REGISTRY_PROFILE',
            'ADAPTIVE_RHO_REGISTRY_PROFILE_HASH', 'ADAPTIVE_RHO_LAUNCH_CAPSULE')
    env = {k: os.environ[k] for k in keys if k in os.environ}
    result = subprocess.run(['/usr/local/bin/node', '/app/host.cjs', mode], input=payload,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                            cwd='/app', timeout=seconds, check=False)
    if result.returncode != 0 or len(result.stdout) > 524288 or len(result.stderr) > 8192:
        # Forward only a fixed, non-secret stage code. Raw child stderr remains
        # suppressed even if it contains an allowed-looking substring.
        code = _child_failure_code(result.stdout, result.stderr)
        if code:
            if code in _REGISTERED_FAILURE_CODES:
                print('adaptive_registered_host_failure_code=' + code, file=sys.stderr)
            elif code in _LAUNCH_FAILURE_CODES:
                print('adaptive_launch_failure_code=' + code, file=sys.stderr)
        raise ValueError('host rejected invocation')
    return json.loads(result.stdout)


def gateway_handler(event, context):
    try:
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 500:
            raise ValueError('insufficient gateway time')
        packet = dict(event=event, context=dict(invokedFunctionArn=context.invoked_function_arn,
                      functionVersion=context.function_version), remainingMilliseconds=min(15000, remaining - 150))
        return _run('--lambda-gateway', packet, min(15, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive gateway failed') from None


def verify_handler(event, context):
    try:
        if event != {'operation': 'verify-installed-runtime'}:
            raise ValueError('invalid offline verification event')
        return _run('--verify-runtime', {}, 20)
    except Exception:
        raise RuntimeError('adaptive offline runtime verification failed') from None


def controller_handler(event, context):
    try:
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 1500:
            raise ValueError('insufficient controller time')
        packet = dict(event=event, context=dict(invokedFunctionArn=context.invoked_function_arn,
                      functionVersion=context.function_version, awsRequestId=context.aws_request_id),
                      remainingMilliseconds=min(120000, remaining - 250))
        return _run('--lambda-controller', packet, min(120, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive controller failed') from None


def watchdog_handler(event, context):
    try:
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 1500:
            raise ValueError('insufficient watchdog time')
        packet = dict(event=event, context=dict(invokedFunctionArn=context.invoked_function_arn,
                      functionVersion=context.function_version), remainingMilliseconds=min(55000, remaining - 250))
        return _run('--lambda-watchdog', packet, min(55, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive watchdog failed') from None


def completion_handler(event, context):
    try:
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 1500:
            raise ValueError('insufficient completion time')
        packet = dict(event=event, context=dict(invokedFunctionArn=context.invoked_function_arn,
                      functionVersion=context.function_version, awsRequestId=context.aws_request_id),
                      remainingMilliseconds=min(120000, remaining - 250))
        return _run('--lambda-completion', packet, min(120, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive completion failed') from None


def launch_handler(event, context):
    try:
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 1500:
            raise ValueError('insufficient launch time')
        packet = dict(event=event, context=dict(invokedFunctionArn=context.invoked_function_arn,
                      functionVersion=context.function_version, awsRequestId=context.aws_request_id),
                      remainingMilliseconds=min(120000, remaining - 250))
        return _run('--lambda-launch', packet, min(120, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive launch failed') from None


def _registered_handler(role, event, context):
    try:
        maximum = {'controller': 120000, 'gateway': 15000, 'watchdog': 55000}[role]
        remaining = context.get_remaining_time_in_millis()
        if type(remaining) is not int or remaining < 1500:
            raise ValueError('insufficient registered host time')
        trusted = dict(invokedFunctionArn=context.invoked_function_arn, functionVersion=context.function_version)
        if role == 'controller':
            trusted['awsRequestId'] = context.aws_request_id
        packet = dict(event=event, context=trusted, remainingMilliseconds=min(maximum, remaining - 250))
        return _run('--lambda-registered-' + role, packet, min(maximum / 1000, (remaining - 100) / 1000))
    except Exception:
        raise RuntimeError('adaptive registered host failed') from None


def registered_controller_handler(event, context):
    return _registered_handler('controller', event, context)


def registered_gateway_handler(event, context):
    return _registered_handler('gateway', event, context)


def registered_watchdog_handler(event, context):
    return _registered_handler('watchdog', event, context)
