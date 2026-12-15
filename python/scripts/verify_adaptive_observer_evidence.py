"""Independent artifact/decision linkage check; synthetic telemetry/ECS, no AWS."""
import hashlib
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource


def main(directory):
    root = Path(__file__).resolve().parents[2]
    path = Path(directory).resolve()
    if not path.is_relative_to(root / 'artifacts/step14b'):
        raise ValueError('requires local step14b evidence')
    load = lambda name: json.loads((path / f'{name}.json').read_text(encoding='utf-8'))
    digest = lambda raw: 'sha256:' + hashlib.sha256(raw).hexdigest()
    compact = lambda obj: json.dumps(obj, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    evidence = load('verification')
    assert evidence['status'] == 'PASS_LOCAL_ADAPTIVE_OBSERVER'
    assert evidence['syntheticTimeTelemetryEcsFunding'] is True and evidence['awsCalls'] == 0
    assert evidence['scienceSuccess'] is False and evidence['automaticBoundaryAndAdmission'] is True
    for name, expected in evidence['sourcePins'].items():
        source = (root / name).resolve()
        assert source.is_relative_to(root) and digest(source.read_bytes()) == expected
    schemas = [json.loads((root / f'schemas/v14b/{name}.schema.json').read_text())
               for name in ('adaptive-observer-pass', 'adaptive-telemetry-round')]
    registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in schemas)
    validator = Draft202012Validator(schemas[0], registry=registry)
    bootstrap = load('bootstrap')
    for sequence in range(4):
        receipt = load(f'observer-{sequence}')
        validator.validate(receipt)
        assert receipt['status'] == ('reconciled' if sequence == 2 else 'applied')
        assert len(receipt['samples']) == 1
        sample = load(f'sample-{sequence}')
        assert receipt['samples'][0]['sha256'] == digest(compact(sample))
        assert receipt['samples'][0]['bootstrapHash'] == digest(compact(bootstrap))
        command = receipt['command']
        assert command['Observation']['Reports'] == [sample]
        assert command['NowUnixSeconds'] == receipt['observedAt'] // 1000 == 1000 + sequence
        assert command['RequestId'] == 'inbox-' + digest(compact({k:v for k,v in command.items() if k != 'RequestId'}))[7:]
        state_command = load(f'command-{command["ExpectedRevision"]}')
        assert state_command['Command'] == command and receipt['beforeHash'] == digest(compact(state_command['State']))
    pending, activated, final = load('pending'), load('activated'), load('session')
    assert pending['Campaign']['Boundary']['Plan']['Parameters']['WorkerCount'] == 1
    target = pending['Campaign']['Boundary']['Pending']['Target']
    assert target['Parameters']['WorkerCount'] == 2
    assert [item['Steps'] for item in pending['Window']] == [800, 80]
    assert activated['Campaign']['Boundary']['Plan'] == target
    assert activated['Campaign']['Boundary']['Pending'] is None
    assert sum(not start['TaskStopped'] for start in activated['Campaign']['Starts']) == 2
    starts = final['Campaign']['Starts']
    assert len(starts) == 3 and all(s['TaskStopped'] and s['Outcome'] == 2 for s in starts)
    assert sum(s['ReservedMicroUsd'] for s in starts) == 300
    assert [s['Partition'] for s in starts] == [0, 0, 1]
    assert len(final['Campaign']['Closures']) == 2 and all(not c['Completed'] for c in final['Campaign']['Closures'])
    calls = load('mock-ecs-calls')
    launches = [c['input'] for c in calls if c['command'] == 'RunTaskCommand']
    assert len(launches) == len({c['clientToken'] for c in launches}) == 3
    assert [c['startedBy'] for c in launches] == [s['Token'] for s in starts]
    for call, start in zip(launches, starts):
        tags = {t['key']: t['value'] for t in call['tags']}
        assert tags['AdaptivePlanHash'] == start['PlanHash'] and tags['AdaptiveEpochId'] == start['EpochId']
    output = dict(status='PASS_INDEPENDENT_LOCAL_OBSERVER', synthetic_telemetry_and_ecs=True,
                  observed_windows=[800, 80], desired_workers=[1, 2], attempts=3,
                  automatic_boundary_and_admission=True, science_success=False, cloud=False,
                  verifier_sha256=digest(Path(__file__).read_bytes()))
    with (path / 'independent-observer.json').open('x', encoding='utf-8') as handle:
        json.dump(output, handle, indent=2)
    print(json.dumps(output))


if __name__ == '__main__':
    main(sys.argv[1])
