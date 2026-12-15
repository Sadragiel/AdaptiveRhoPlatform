"""Envelope shape tests; session semantics remain enforced by the C# reducer."""
import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
HASH = 'sha256:' + 'a' * 64
FILE = {'base64': 'e30=', 'sha256': HASH}
ASSIGNMENT = dict(SchemaVersion='14B.adaptive-worker-assignment.1', State=dict(
    SchemaVersion='14B.adaptive-session.2', Campaign={}, Tasks=[], Telemetry={}),
    Token='local', Fence=1, TaskId='local/worker', PlanHash=HASH,
    ExecutionProfileHash=HASH, DeadlineUnixSeconds=2000,
    ProgressIntervalMilliseconds=1000, MaximumSamples=128)
RESULT = dict(schemaVersion='14B.adaptive-result.1', dispatchHash=HASH,
    taskId='arn:aws:ecs:us-east-1:' + '0' * 12 + ':task/adaptive-rho-dev-execution/' + '1' * 32,
    assignmentHash=HASH, runtimeInventoryHash=HASH, finalObservation=FILE,
    files={name: FILE for name in ['result.json', 'manifest.json', 'runtime.json']})


def validator(name):
    schema = json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


@pytest.mark.parametrize('name,value', [('adaptive-worker-assignment', ASSIGNMENT), ('adaptive-result', RESULT)])
def test_shapes_and_required_fields(name, value):
    check = validator(name)
    check.validate(value)
    for key in value:
        broken = copy.deepcopy(value)
        del broken[key]
        with pytest.raises(ValidationError):
            check.validate(broken)
    with pytest.raises(ValidationError):
        check.validate({**value, 'extra': True})


@pytest.mark.parametrize('key,value', [('Fence', 0), ('Fence', 17), ('DeadlineUnixSeconds', 0),
    ('ProgressIntervalMilliseconds', 99), ('ProgressIntervalMilliseconds', 60001),
    ('MaximumSamples', 1), ('MaximumSamples', 129), ('PlanHash', HASH + '\n'), ('Token', '../escape')])
def test_bad_assignment(key, value):
    with pytest.raises(ValidationError):
        validator('adaptive-worker-assignment').validate({**ASSIGNMENT, key: value})


@pytest.mark.parametrize('key,value', [('schemaVersion', '14A.1'), ('taskId', 'arbitrary'), ('dispatchHash', HASH + '\n'),
    ('finalObservation', {**FILE, 'base64': 'not-base64'}), ('finalObservation', {**FILE, 'base64': 'e30=' * 3000})])
def test_bad_result(key, value):
    with pytest.raises(ValidationError):
        validator('adaptive-result').validate({**RESULT, key: value})
