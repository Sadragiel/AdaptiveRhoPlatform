"""Container-only QA: real official RIC + Python bridge + Node + .NET/Python.

Run with --network none and read-only evidence mount at /evidence. The Runtime
API exists only on this container's loopback. No SDK credentials/endpoints.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def runtime_round(handler, event, success):
    responses = []; received = threading.Event(); stop = threading.Event(); gets = []
    wire = json.dumps(event, separators=(',', ':')).encode()
    class API(BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def do_GET(self):
            assert self.path == '/2018-06-01/runtime/invocation/next'
            gets.append(self.path)
            if len(gets) > 1:
                stop.wait(30)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(wire)))
            self.send_header('Lambda-Runtime-Aws-Request-Id', 'local-host-test')
            self.send_header('Lambda-Runtime-Deadline-Ms', str(int(time.time()*1000)+30000))
            self.send_header('Lambda-Runtime-Invoked-Function-Arn', 'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-gateway:worker-ingress')
            self.end_headers(); self.wfile.write(wire)
        def do_POST(self):
            size = int(self.headers['Content-Length']); assert 0 < size <= 524288
            responses.append((self.path, self.rfile.read(size)))
            self.send_response(202); self.send_header('Content-Length', '0'); self.end_headers(); received.set()
    server = ThreadingHTTPServer(('127.0.0.1', 0), API); server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    env = {'PATH':'/usr/local/bin:/usr/bin:/bin', 'PYTHONPATH':'/app/python', 'PYTHONDONTWRITEBYTECODE':'1',
           'AWS_LAMBDA_RUNTIME_API':f'127.0.0.1:{server.server_port}', 'AWS_REGION':'us-east-1',
           'AWS_LAMBDA_FUNCTION_NAME':'adaptive-rho-dev-adaptive-gateway', 'AWS_LAMBDA_FUNCTION_VERSION':'1',
           'AWS_LAMBDA_FUNCTION_MEMORY_SIZE':'512', 'AWS_LAMBDA_LOG_GROUP_NAME':'local', 'AWS_LAMBDA_LOG_STREAM_NAME':'local'}
    process = subprocess.Popen(['/usr/local/bin/python3.12','-m','awslambdaric',handler], env=env,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd='/app')
    start = time.monotonic()
    try:
        assert received.wait(25), 'official RIC did not return an invocation response'
        assert len(responses) == 1
        path, raw = responses[0]
        assert path == '/2018-06-01/runtime/invocation/local-host-test/' + ('response' if success else 'error'), raw
        result = json.loads(raw)
        if success:
            assert result['status'] == 'PASS_INSTALLED_ADAPTIVE_HOST' and result['network'] is False
        else:
            expected = ('registered host' if '.registered_' in handler else
                        handler.rsplit('.', 1)[1].removesuffix('_handler'))
            assert result['errorMessage'] == f'adaptive {expected} failed'
        return {'handler':handler, 'accepted':success, 'elapsedSeconds':round(time.monotonic()-start, 3)}
    finally:
        process.terminate()
        try: logs = process.communicate(timeout=4)
        except subprocess.TimeoutExpired:
            process.kill(); logs = process.communicate(timeout=4)
        stop.set(); server.shutdown(); server.server_close(); thread.join(timeout=4)
        if not received.is_set():
            # Local credential-free runtime diagnostics only, bounded in size.
            print(logs[1][-2000:].decode(errors='replace'))


def main():
    assert os.getuid() == 65532
    import awslambdaric
    assert awslambdaric.__version__ == '4.0.3'
    rounds = [runtime_round('adaptive_rho.adaptive_host_ric.verify_handler', {'operation':'verify-installed-runtime'}, True),
              runtime_round('adaptive_rho.adaptive_host_ric.gateway_handler', {}, False),
              runtime_round('adaptive_rho.adaptive_host_ric.controller_handler', {}, False),
              runtime_round('adaptive_rho.adaptive_host_ric.watchdog_handler', {'schemaVersion':'14B.adaptive-watchdog-request.1'}, False),
              *[runtime_round('adaptive_rho.adaptive_host_ric.' + name + '_handler', {}, False)
                for name in ('completion', 'launch', 'registered_controller', 'registered_gateway', 'registered_watchdog')]]
    payload = {key:base64.b64encode(Path('/evidence', name).read_bytes()).decode() for key,name in
               [('input','input.json'), ('result','result-0.json')]}
    result = subprocess.run(['/usr/local/bin/node','/app/host.cjs','--verify-equation'],
                            input=json.dumps(payload).encode(), capture_output=True, timeout=20, check=True)
    proof = json.loads(result.stdout)
    assert proof['equationVerified'] is True and proof['discreteLog'] == '203'
    # Replay four RECORDED synthetic observations with the installed Release
    # controller, not a Python/TypeScript substitute. Compare entire states with
    # the earlier actual Debug-controller/DynamoDB Local evidence. No dispatch.
    observer = Path('/observer-evidence')
    commands = [json.loads((observer/f'command-{revision}.json').read_bytes()) for revision in (2,3,4,5)]
    pending = json.loads((observer/'pending.json').read_bytes())
    replay_pins = {}
    for index, (revision, command) in enumerate(zip((2,3,4,5), commands)):
        output = subprocess.run(['/usr/share/dotnet/dotnet','/app/controller/AdaptiveRho.Cli.dll','adaptive-session'],
            input=json.dumps(command, separators=(',', ':')).encode(), capture_output=True, timeout=10, check=True,
            env={'DOTNET_NOLOGO':'1','DOTNET_CLI_TELEMETRY_OPTOUT':'1'}, cwd='/app')
        after = json.loads(output.stdout)['State']
        expected = commands[index+1]['State'] if index < 3 else pending
        assert after == expected, f'controller state differs at revision {revision}'
        replay_pins[f'command-{revision}.json'] = 'sha256:'+hashlib.sha256((observer/f'command-{revision}.json').read_bytes()).hexdigest()
    assert after['Campaign']['Boundary']['Plan']['Parameters']['WorkerCount'] == 1
    assert after['Campaign']['Boundary']['Pending']['Target']['Parameters']['WorkerCount'] == 2
    # New versioned budget behavior in the actual installed Release DLL. These
    # are credential-free trusted-host metric fixtures, not live worker input.
    def controller(packet):
        completed = subprocess.run(['/usr/share/dotnet/dotnet','/app/controller/AdaptiveRho.Cli.dll','adaptive-session'],
            input=json.dumps(packet, separators=(',', ':')).encode(), capture_output=True, timeout=10, check=True,
            env={'DOTNET_NOLOGO':'1','DOTNET_CLI_TELEMETRY_OPTOUT':'1'}, cwd='/app')
        return json.loads(completed.stdout)
    config_hash = after['Campaign']['Boundary']['Plan']['Parameters']['ConfigurationHash']
    create = dict(SchemaVersion='14B.adaptive-request.1', Action='create', MaximumReservedMicroUsd=167000, PerStartReserveMicroUsd=2700,
        Plan=dict(SchemaVersion='14B.epoch-plan.2', CampaignId='container-budget-local', LogicalPartitions=2,
            MaximumConcurrentWorkers=2, MaximumTotalStarts=8, DeadlineUnixSeconds=2000,
            Parameters=dict(DistinguishedBits=3, BatchSize=16, WorkerCount=1, TaskAllocation=2, RestartLimit=3,
                ConfigurationHash=config_hash, EpochId='initial', ExperimentId='cost-local')),
        Bounds=dict(MaximumWorkers=2, MinimumSamples=3, MovingWindow=3,
            ReservedOverheadPolicy=dict(SchemaVersion='14B.reserved-overhead-policy.1', FixedReservedMicroUsd=135324,
                MaximumMicroUsd=167000, EvidenceHash='sha256:'+'a'*64)))
    initial = controller(create)['State']
    def metric(state, sequence, cost, steps):
        plan = state['Campaign']['Boundary']['Plan']
        sample = dict(Sequence=sequence, EpochId='initial', ConfigurationHash=config_hash, Steps=steps,
            WindowSeconds=10, DistinguishedPoints=steps//8, QueueDepth=0, QueueCapacity=100,
            StoreLatencyMilliseconds=10, Restarts=0, InformativeCollisions=0, UninformativeCollisions=0,
            MemoryBytes=1000, Failures=0, ActiveWorkers=0, MissingWorkers=0, EstimatedCostUsd=cost, BudgetLimitUsd=.167)
        command = dict(RequestId='metric-'+str(sequence), ExpectedRevision=state['Revision'], Operation='metrics',
            ExpectedPlanHash='sha256:'+hashlib.sha256(json.dumps(plan, separators=(',', ':')).encode()).hexdigest(),
            NowUnixSeconds=1000+sequence, ExecutionProfileHash=plan['Parameters']['ExecutionProfileHash'], Sample=sample)
        return controller(dict(SchemaVersion='14B.adaptive-request.1', Action='apply', State=state, Command=command))
    state = initial
    for sequence, (cost, steps) in enumerate(((.140322, 800), (.141471, 800), (.142620, 80))):
        result = metric(state, sequence, cost, steps)
        state = result['State']
    assert result['Decision']['ReasonCode'] == 'sudden_slowdown'
    assert state['Campaign']['Boundary']['Pending']['Target']['Parameters']['WorkerCount'] == 2
    assert state['LastEstimatedCostUsd'] == .142620
    stopped = metric(initial, 0, .158650, 0)
    assert stopped['Decision']['StopRequested'] and stopped['Decision']['ReasonCode'] == 'budget_stop'
    assert stopped['State']['Campaign']['Boundary']['Stopped']
    import importlib.util
    assert importlib.util.find_spec('torch') is None and importlib.util.find_spec('numpy') is None
    print(json.dumps(dict(status='PASS_ACTUAL_ADAPTIVE_HOST_CONTAINER', officialRicVersion=awslambdaric.__version__,
          runtimeRounds=rounds, independentEquation=proof, externalNetwork=False, awsCalls=0, user=65532,
          scientificPackagesAbsent=True, reservedOverheadPolicyRepair=dict(version='14B.reserved-overhead-policy.1',
              desiredWorkers=[1,2], fullCostPreserved=True, full95Stop=True, syntheticMetrics=True),
          recordedControllerReplay=dict(commands=4, entireStatesMatch=True,
              syntheticTelemetry=True, desiredWorkers=[1,2], sourcePins=replay_pins))))


if __name__ == '__main__':
    main()
