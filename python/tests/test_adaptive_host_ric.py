import json
from types import SimpleNamespace
import pytest
from adaptive_rho import adaptive_host_ric as bridge


def context(remaining=4000):
    return SimpleNamespace(invoked_function_arn='arn:fixture', function_version='1', get_remaining_time_in_millis=lambda:remaining)


def test_gateway_mode_and_context_are_not_event_selected(monkeypatch):
    calls = []
    monkeypatch.setattr(bridge, '_run', lambda *args: calls.append(args) or {'statusCode':200})
    event = {'mode':'--verify-runtime', 'context':{'functionVersion':'999'}}
    assert bridge.gateway_handler(event, context()) == {'statusCode':200}
    mode, packet, timeout = calls[0]
    assert mode == '--lambda-gateway'
    assert packet['context'] == dict(invokedFunctionArn='arn:fixture', functionVersion='1')
    assert packet['remainingMilliseconds'] == 3850 and timeout == 3.9


@pytest.mark.parametrize('remaining', [0, 499, True, 4.5])
def test_insufficient_time_cannot_start_child(monkeypatch, remaining):
    monkeypatch.setattr(bridge, '_run', lambda *args: pytest.fail('must not start'))
    with pytest.raises(RuntimeError, match='adaptive gateway failed'):
        bridge.gateway_handler({}, context(remaining))


def test_errors_are_sanitized(monkeypatch):
    def fail(*args): raise RuntimeError('SECRET_ACCESS_KEY=should-not-leak')
    monkeypatch.setattr(bridge, '_run', fail)
    with pytest.raises(RuntimeError, match='^adaptive gateway failed$') as caught:
        bridge.gateway_handler({}, context())
    assert caught.value.__suppress_context__


def test_subprocess_has_fixed_paths_bounded_timeout_and_filtered_environment(monkeypatch):
    calls = []
    monkeypatch.setenv('AWS_SECRET_ACCESS_KEY', 'synthetic-role-secret')
    monkeypatch.setenv('ADAPTIVE_RHO_LAUNCH_CAPSULE', 'bounded-inline-capsule')
    monkeypatch.setenv('ADAPTIVE_RHO_LAUNCH_REFERENCE', 'historical-s3-reference')
    monkeypatch.setenv('NODE_OPTIONS', '--require malicious')
    monkeypatch.setenv('AWS_PROFILE', 'operator')
    def run(*args, **kwargs):
        calls.append((args, kwargs))
        return SimpleNamespace(returncode=0, stdout=b'{"ok":true}', stderr=b'')
    monkeypatch.setattr(bridge.subprocess, 'run', run)
    assert bridge._run('--lambda-gateway', {}, 3) == {'ok':True}
    args, kwargs = calls[0]
    assert args[0] == ['/usr/local/bin/node', '/app/host.cjs', '--lambda-gateway']
    assert kwargs['timeout'] == 3 and kwargs['input'] == b'{}'
    assert 'NODE_OPTIONS' not in kwargs['env'] and 'AWS_PROFILE' not in kwargs['env']
    assert kwargs['env']['AWS_SECRET_ACCESS_KEY'] == 'synthetic-role-secret'
    assert kwargs['env']['ADAPTIVE_RHO_LAUNCH_CAPSULE'] == 'bounded-inline-capsule'
    assert 'ADAPTIVE_RHO_LAUNCH_REFERENCE' not in kwargs['env']


def test_verify_handler_is_offline_and_closed(monkeypatch):
    calls = []
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'network':False})
    assert bridge.verify_handler({'operation':'verify-installed-runtime'}, context()) == {'network':False}
    assert calls[0][0] == '--verify-runtime'
    with pytest.raises(RuntimeError):
        bridge.verify_handler({'operation':'verify-installed-runtime', 'launch':True}, context())


@pytest.mark.parametrize('result', [SimpleNamespace(returncode=1, stdout=b'{}', stderr=b''),
    SimpleNamespace(returncode=0, stdout=b'X'*524289, stderr=b''), SimpleNamespace(returncode=0, stdout=b'{}', stderr=b'X'*8193)])
def test_bad_child_output_is_rejected(monkeypatch, result):
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError):
        bridge._run('--lambda-gateway', {}, 3)


@pytest.mark.parametrize('code', [
    'WATCHDOG_PRE_REGISTRY', 'WATCHDOG_PRE_SCIENTIFIC_RECONCILIATION',
    'WATCHDOG_PRE_ADAPTIVE_SCAN', 'WATCHDOG_PRE_ADAPTIVE_CORRUPT',
    'WATCHDOG_PRE_ADAPTIVE_ACTIVE', 'WATCHDOG_PRE_ADAPTIVE_PAGINATION',
    'REGISTERED_IDENTITY', 'REGISTERED_EVENT',
    'REGISTERED_REGISTRY', 'REGISTERED_BINDING'])
def test_registered_stage_code_is_logged_without_forwarding_raw_child_stderr(monkeypatch, capsys, code):
    result = SimpleNamespace(returncode=1, stdout=b'', stderr=('ADAPTIVE_HOST_FAILED:' + code + '\n').encode())
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError, match='^host rejected invocation$'):
        bridge._run('--lambda-registered-watchdog', {}, 3)
    assert capsys.readouterr().err == 'adaptive_registered_host_failure_code=' + code + '\n'


@pytest.mark.parametrize('code', [
    'LAUNCH_CAPSULE_AUTH', 'LAUNCH_CAPSULE_TRANSPORT',
    'LAUNCH_CAPSULE_METADATA', 'LAUNCH_CAPSULE_BINDING',
    'LAUNCH_CAPSULE_IDENTITY', 'LAUNCH_CAPSULE_OTHER',
    'LAUNCH_SERVICE_EVIDENCE',
    'LAUNCH_ADMISSION_AUTH', 'LAUNCH_ADMISSION_CONDITION',
    'LAUNCH_ADMISSION_OTHER', 'LAUNCH_REGISTRY', 'LAUNCH_CONTROLLER_START'])
def test_launch_stage_code_is_logged_without_forwarding_raw_child_stderr(monkeypatch, capsys, code):
    result = SimpleNamespace(returncode=1, stdout=b'', stderr=('ADAPTIVE_HOST_FAILED:' + code + '\n').encode())
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError, match='^host rejected invocation$'):
        bridge._run('--lambda-launch', {}, 3)
    assert capsys.readouterr().err == 'adaptive_launch_failure_code=' + code + '\n'


@pytest.mark.parametrize('code,prefix', [
    ('LAUNCH_CAPSULE_TRANSPORT', 'adaptive_launch_failure_code='),
    ('WATCHDOG_PRE_REGISTRY', 'adaptive_registered_host_failure_code=')])
def test_exact_stdout_failure_envelope_survives_mixed_child_stderr(monkeypatch, capsys, code, prefix):
    stdout = json.dumps({'adaptiveHostFailureCode':'ADAPTIVE_HOST_FAILED:' + code}, separators=(',', ':')).encode() + b'\n'
    result = SimpleNamespace(returncode=1, stdout=stdout, stderr=b'non-sensitive SDK warning\n')
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError, match='^host rejected invocation$'):
        bridge._run('--lambda-launch' if code.startswith('LAUNCH_') else '--lambda-registered-watchdog', {}, 3)
    assert capsys.readouterr().err == prefix + code + '\n'


@pytest.mark.parametrize('stdout', [
    b'{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT","extra":true}\n',
    b' {"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT"}\n',
    b'{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:UNKNOWN_STAGE"}\n',
    b'SECRET\n{"adaptiveHostFailureCode":"ADAPTIVE_HOST_FAILED:LAUNCH_CAPSULE_TRANSPORT"}\n'])
def test_noncanonical_or_unknown_stdout_failure_envelope_is_suppressed(monkeypatch, capsys, stdout):
    result = SimpleNamespace(returncode=1, stdout=stdout, stderr=b'mixed warning\n')
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError):
        bridge._run('--lambda-launch', {}, 3)
    assert capsys.readouterr().err == ''


@pytest.mark.parametrize('stderr', [
    b'ADAPTIVE_HOST_FAILED:UNKNOWN_STAGE\n',
    b'SECRET=must-not-leak\nADAPTIVE_HOST_FAILED:WATCHDOG_TICK\n',
    b'ADAPTIVE_HOST_FAILED:WATCHDOG_TICK extra\n'])
def test_unknown_or_mixed_child_stderr_is_fully_suppressed(monkeypatch, capsys, stderr):
    result = SimpleNamespace(returncode=1, stdout=b'', stderr=stderr)
    monkeypatch.setattr(bridge.subprocess, 'run', lambda *a, **k: result)
    with pytest.raises(ValueError):
        bridge._run('--lambda-registered-watchdog', {}, 3)
    assert capsys.readouterr().err == ''


def test_controller_has_fixed_mode_trusted_request_id_and_bounded_time(monkeypatch):
    calls=[]
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'status':'progress'})
    c=context(150000);c.aws_request_id='trusted-context-id'
    assert bridge.controller_handler({'owner':'event-owner'}, c) == {'status':'progress'}
    mode, packet, timeout=calls[0]
    assert mode=='--lambda-controller' and timeout==120
    assert packet['context']['awsRequestId']=='trusted-context-id' and packet['remainingMilliseconds']==120000


@pytest.mark.parametrize('remaining', [0,1499,True,1.5])
def test_controller_low_time_never_starts_child(monkeypatch, remaining):
    monkeypatch.setattr(bridge, '_run', lambda *a: pytest.fail('must not start'))
    with pytest.raises(RuntimeError, match='^adaptive controller failed$'):
        bridge.controller_handler({}, context(remaining))


def test_watchdog_has_fixed_mode_trusted_context_and_shorter_deadline(monkeypatch):
    calls=[]
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'healthyAt':1000})
    assert bridge.watchdog_handler({'mode':'launch'}, context(120000)) == {'healthyAt':1000}
    mode,packet,timeout=calls[0]
    assert mode=='--lambda-watchdog' and timeout==55 and packet['remainingMilliseconds']==55000
    assert packet['context']==dict(invokedFunctionArn='arn:fixture',functionVersion='1')


@pytest.mark.parametrize('remaining',[0,1499,True,1.5])
def test_watchdog_low_time_never_starts_child(monkeypatch,remaining):
    monkeypatch.setattr(bridge,'_run',lambda *a:pytest.fail('must not start'))
    with pytest.raises(RuntimeError,match='^adaptive watchdog failed$'):
        bridge.watchdog_handler({},context(remaining))


def test_completion_has_fixed_mode_request_id_and_bounded_time(monkeypatch):
    calls = []
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'callbackAcknowledged': True})
    c = context(150000)
    c.aws_request_id = 'trusted-context-id'
    assert bridge.completion_handler({'mode': '--verify-runtime'}, c)['callbackAcknowledged']
    mode, packet, timeout = calls[0]
    assert mode == '--lambda-completion' and timeout == 120
    assert packet['context']['awsRequestId'] == c.aws_request_id and packet['remainingMilliseconds'] == 120000


@pytest.mark.parametrize('remaining', [0, 1499, True, 1.5])
def test_completion_low_time_never_starts_child(monkeypatch, remaining):
    monkeypatch.setattr(bridge, '_run', lambda *a: pytest.fail('must not start'))
    with pytest.raises(RuntimeError, match='^adaptive completion failed$'):
        bridge.completion_handler({}, context(remaining))


def test_completion_error_never_leaks_callback_capability(monkeypatch):
    def fail(*a):
        raise RuntimeError('RAW_TASK_TOKEN')
    monkeypatch.setattr(bridge, '_run', fail)
    c = context()
    c.aws_request_id = 'context-id'
    with pytest.raises(RuntimeError, match='^adaptive completion failed$') as caught:
        bridge.completion_handler({}, c)
    assert caught.value.__suppress_context__


@pytest.mark.parametrize('role,maximum', [('controller', 120000), ('gateway', 15000), ('watchdog', 55000)])
def test_registered_handlers_have_fixed_mode_and_filtered_context(monkeypatch, role, maximum):
    calls = []
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'ok': True})
    c = context(150000)
    c.aws_request_id = 'trusted-id'
    assert getattr(bridge, 'registered_' + role + '_handler')({'mode': 'launch'}, c) == {'ok': True}
    mode, packet, timeout = calls[0]
    assert mode == '--lambda-registered-' + role and timeout == maximum / 1000
    assert packet['remainingMilliseconds'] == maximum
    assert ('awsRequestId' in packet['context']) == (role == 'controller')


@pytest.mark.parametrize('role', ['controller', 'gateway', 'watchdog'])
@pytest.mark.parametrize('remaining', [0, 1499, True, 1.5])
def test_registered_low_time_never_starts_child(monkeypatch, role, remaining):
    monkeypatch.setattr(bridge, '_run', lambda *a: pytest.fail('must not start'))
    with pytest.raises(RuntimeError, match='^adaptive registered host failed$'):
        getattr(bridge, 'registered_' + role + '_handler')({}, context(remaining))


def test_launch_fixed_entrypoint_and_context(monkeypatch):
    calls = []
    monkeypatch.setattr(bridge, '_run', lambda *a: calls.append(a) or {'started': True})
    c = context(150000)
    c.aws_request_id = 'trusted-id'
    assert bridge.launch_handler({'mode': 'arbitrary'}, c) == {'started': True}
    mode, packet, timeout = calls[0]
    assert mode == '--lambda-launch' and timeout == 120
    assert packet['remainingMilliseconds'] == 120000
    assert packet['context']['awsRequestId'] == c.aws_request_id


@pytest.mark.parametrize('remaining', [0, 1499, True, 1.5])
def test_launch_low_time_never_starts_child(monkeypatch, remaining):
    monkeypatch.setattr(bridge, '_run', lambda *a: pytest.fail('must not start'))
    with pytest.raises(RuntimeError, match='^adaptive launch failed$'):
        bridge.launch_handler({}, context(remaining))


def test_launch_error_redacts_callback_token(monkeypatch):
    def fail(*a):
        raise RuntimeError('SECRET_TASK_TOKEN')
    monkeypatch.setattr(bridge, '_run', fail)
    c = context()
    c.aws_request_id = 'trusted-id'
    with pytest.raises(RuntimeError, match='^adaptive launch failed$') as caught:
        bridge.launch_handler({}, c)
    assert caught.value.__suppress_context__
