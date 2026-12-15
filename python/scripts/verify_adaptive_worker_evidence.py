"""Read local worker evidence and independently check bounded xG=Q; no AWS.

This is a component correctness fixture using a training context, NOT a pilot,
held-out quality assessment or cloud-authentication proof.
"""
import base64
import hashlib
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from adaptive_rho.scientific_semantic_validator_v2 import _integer, _prime, _multiply
from adaptive_rho.adaptive_result_equation import verify_adaptive_equation


def main(directory):
    root = Path(__file__).resolve().parents[2]
    path = Path(directory).resolve()
    if not path.is_relative_to(root / 'artifacts/step14b'):
        raise ValueError('requires local step14b artifact directory')
    load = lambda p: json.loads(p.read_text(encoding='utf-8'))
    digest = lambda b: 'sha256:' + hashlib.sha256(b).hexdigest()
    evidence = load(path / 'verification.json')
    if evidence['cloud'] is not False or evidence['status'] != 'PASS_LOCAL_WORKER_PROVENANCE':
        raise ValueError('not a local worker fixture')
    for name, expected in evidence['sourcePins'].items():
        source = (root / name).resolve()
        if not source.is_relative_to(root) or digest(source.read_bytes()) != expected:
            raise ValueError('source pin changed')
    result_schema = Draft202012Validator(load(root / 'schemas/v14b/adaptive-result.schema.json'))
    assignment_schema = Draft202012Validator(load(root / 'schemas/v14b/adaptive-worker-assignment.schema.json'))
    round_schema = Draft202012Validator(load(root / 'schemas/v14b/adaptive-telemetry-round.schema.json'))
    context = load(path / 'context.json')
    p, q = _integer(context['modulus'], 4096), _integer(context['subgroup_order'], 4096)
    assert p > 3 and _prime(p) and _prime(q)
    a, b = _integer(context['a'], p - 1), _integer(context['b'], p - 1)
    assert (4 * a ** 3 + 27 * b ** 2) % p != 0
    def point(name):
        item = context[name]
        x, y = _integer(item['x'], p - 1), _integer(item['y'], p - 1)
        assert (y * y - x ** 3 - a * x - b) % p == 0
        return x, y
    g, target = point('generator'), point('target')
    assert _multiply(g, q, p, a) is None and _multiply(target, q, p, a) is None
    answers = []
    for index in range(2):
        raw = (path / f'result-{index}.json').read_bytes()
        result, expected = json.loads(raw), load(path / f'expectation-{index}.json')
        result_schema.validate(result)
        assert digest(raw) == expected['resultHash']
        for value in [*result['files'].values(), result['finalObservation']]:
            assert digest(base64.b64decode(value['base64'], validate=True)) == value['sha256']
        assert result['finalObservation']['sha256'] == expected['finalObservationHash']
        scientific = json.loads(base64.b64decode(result['files']['result.json']['base64']))
        assert scientific['verified'] is True
        scalar = _integer(scientific['discrete_log'], q - 1)
        assert _multiply(g, scalar, p, a) == target
        assert _multiply(g, (scalar + 1) % q, p, a) != target  # Negative control.
        answers.append(scalar)
        if evidence.get('transport') == 'REAL_SIGV4_CLIENT_LOCAL_FETCH_AND_S3_PORTS':
            transport = load(path / f'transport-{index}.json')
            assert transport['network'] == 'LOCAL_FETCH_AND_S3_PORTS_NO_AWS'
            assert transport['httpCalls'] >= 5
            assert (path / f'published-result-{index}.json').read_bytes() == raw
            publication = transport['publication']
            assert publication['sha256'] == digest(raw) and publication['bytes'] == len(raw)
            commands = transport['requests']
            assert [c['command'] for c in commands] == ['GetObjectCommand', 'PutObjectCommand', 'GetObjectCommand']
            dispatch = load(path / f'dispatch-{index}.json')
            assert commands[0]['key'] == dispatch['input']['key'] and commands[0]['version'] == dispatch['input']['version']
            assert commands[1]['key'] == commands[2]['key'] == publication['key']
            assert commands[2]['version'] == publication['version']
            receipt = load(path / f'acceptance-{index}.json')
            assert receipt['result'] == publication
    assert len(set(answers)) == 1
    for filename in path.glob('observation-*.json'):
        report = load(filename)
        round_schema.validate(dict(SchemaVersion='14B.telemetry-round.1',
            ObservedAtUnixMilliseconds=report['GeneratedAtUnixMilliseconds'], EstimatedCostUsd=0, Reports=[report]))
    for filename in path.glob('adaptive-*/assignment.json'):
        assignment_schema.validate(load(filename))
    bootstrap_schema = Draft202012Validator(load(root / 'schemas/v14b/adaptive-bootstrap.schema.json'))
    for filename in path.glob('bootstrap-*.json'):
        bootstrap_schema.validate(load(filename))
    observer_schemas = [load(root / f'schemas/v14b/{name}.schema.json') for name in
                        ('adaptive-observer-pass', 'adaptive-telemetry-round')]
    observer_registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in observer_schemas)
    observer_validator = Draft202012Validator(observer_schemas[0], registry=observer_registry)
    compact = lambda value: json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    observer_count = 0
    for filename in path.glob('observer-*.json'):
        receipt = load(filename)
        observer_validator.validate(receipt)
        for sample in receipt['samples']:
            index = next(i for i in range(2) if load(path / f'dispatch-{i}.json')['token'] == sample['token'])
            assert digest((path / f'observation-{index}-{sample["sequence"]}.json').read_bytes()) == sample['sha256']
            assert digest((path / f'bootstrap-{index}.json').read_bytes()) == sample['bootstrapHash']
        command = receipt['command']
        if command is not None:
            stored = load(path / f'command-{command["ExpectedRevision"]}.json')
            assert command == stored['Command']
            assert receipt['beforeHash'] == digest(compact(stored['State']))
            assert receipt['observedAt'] == command['Observation']['ObservedAtUnixMilliseconds']
            assert command['NowUnixSeconds'] == receipt['observedAt'] // 1000
            assert command['RequestId'] == 'inbox-' + digest(compact({k:v for k,v in command.items() if k != 'RequestId'}))[7:]
        observer_count += 1
    accepted_count = 0
    if evidence['scienceAcceptance'] == 'INDEPENDENT_BOUNDED_EQUATION_AND_SESSION_ACCEPTANCE':
        schemas = [load(root / f'schemas/v14b/{name}.schema.json') for name in
                   ('adaptive-equation', 'adaptive-acceptance', 'adaptive-campaign-report')]
        registry = Registry().with_resources((schema['$id'], Resource.from_contents(schema)) for schema in schemas)
        report = load(path / 'campaign-report.json')
        Draft202012Validator(schemas[2], registry=registry).validate(report)
        session_bytes = (path / 'session.json').read_bytes()
        session = json.loads(session_bytes)
        assert report['sessionHash'] == digest(session_bytes)
        starts = session['Campaign']['Starts']
        assert report['activeReservations'] == 0 and all(t['TaskStopped'] for t in starts)
        assert len(starts) == len(report['attempts']) == evidence['attempts'] == 3
        assert sum(t['ReservedMicroUsd'] for t in starts) == report['reservedMicroUsd'] == evidence['reservedMicroUsd'] == 300
        assert report['reservationIsBilledCost'] is False
        assert [t['Outcome'] for t in starts] == [2, 1, 1]
        assert [t['Fence'] for t in starts] == [1, 2, 1]
        assert session['Campaign']['Closures'] == [dict(EpochId='initial', Completed=True, Reason='independent-local-equation')]
        for index in range(2):
            raw = (path / f'acceptance-{index}.json').read_bytes()
            receipt = json.loads(raw)
            Draft202012Validator(schemas[1], registry=registry).validate(receipt)
            result = next(r for r in session['Results'] if r['Token'] == receipt['token'])
            assert result['Outcome'] == 1 and result['ArtifactHash'] == digest(raw)
            actual = verify_adaptive_equation((path / 'input.json').read_bytes(), (path / f'result-{index}.json').read_bytes())
            assert receipt['equation'] == actual
            attempt = next(a for a in report['attempts'] if a['token'] == receipt['token'])
            assert attempt['acceptance'] == receipt and attempt['terminalEvidenceHash'] == digest(raw)
            accepted_count += 1
    output = dict(status='PASS_INDEPENDENT_LOCAL_EQUATION', discrete_log=str(answers[0]),
        modulus=p, subgroup_order=q, partitions=2, negative_equations_rejected=2,
        accepted_receipts_checked=accepted_count,
        trusted_observer_receipts_checked=observer_count,
        training_fixture=True, cloud=False, verifier_sha256=digest(Path(__file__).read_bytes()))
    with (path / 'independent-equation.json').open('x', encoding='utf-8') as handle:
        json.dump(output, handle, indent=2)
    print(json.dumps(output))


if __name__ == '__main__':
    main(sys.argv[1])
