"""Offline check for the redacted registered-host and launch failure boundary."""
import contextlib
import io
import json
from types import SimpleNamespace

from adaptive_rho import adaptive_host_ric as bridge


def check(child_stderr, expected, mode='--lambda-registered-watchdog', child_stdout=b''):
    original = bridge.subprocess.run
    bridge.subprocess.run = lambda *args, **kwargs: SimpleNamespace(
        returncode=1, stdout=child_stdout, stderr=child_stderr)
    captured = io.StringIO()
    try:
        with contextlib.redirect_stderr(captured):
            try:
                bridge._run(mode, {}, 3)
            except ValueError as error:
                assert str(error) == 'host rejected invocation'
            else:
                raise AssertionError('failed child was accepted')
    finally:
        bridge.subprocess.run = original
    assert captured.getvalue() == expected


check(
    b'ADAPTIVE_HOST_FAILED:WATCHDOG_PRE_REGISTRY\n',
    'adaptive_registered_host_failure_code=WATCHDOG_PRE_REGISTRY\n')
for code in ('REGISTERED_IDENTITY', 'REGISTERED_EVENT',
             'REGISTERED_REGISTRY', 'REGISTERED_BINDING'):
    check(
        ('ADAPTIVE_HOST_FAILED:' + code + '\n').encode(),
        'adaptive_registered_host_failure_code=' + code + '\n')
for code in ('LAUNCH_ADMISSION_AUTH', 'LAUNCH_ADMISSION_CONDITION',
             'LAUNCH_ADMISSION_OTHER', 'LAUNCH_REGISTRY',
             'LAUNCH_CONTROLLER_START'):
    check(
        ('ADAPTIVE_HOST_FAILED:' + code + '\n').encode(),
        'adaptive_launch_failure_code=' + code + '\n',
        '--lambda-launch')
check(b'ADAPTIVE_HOST_FAILED:UNKNOWN_STAGE\n', '')
check(b'SECRET=must-not-leak\nADAPTIVE_HOST_FAILED:WATCHDOG_TICK\n', '')
check(
    b'SDK warning that must not be forwarded\n',
    'adaptive_launch_failure_code=LAUNCH_CAPSULE_TRANSPORT\n',
    '--lambda-launch',
    b'{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT"}\n')
check(
    b'SDK warning\n', '', '--lambda-launch',
    b'{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT","extra":true}\n')
print(json.dumps({
    'status': 'PASS_ADAPTIVE_HOST_FAILURE_CODE_REDACTION',
    'knownStageVisible': True,
    'launchStageVisible': True,
    'unknownAndMixedStderrSuppressed': True,
    'canonicalStdoutSideChannel': True,
    'awsCalls': 0,
}))
