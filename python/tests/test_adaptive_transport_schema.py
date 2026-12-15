import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
HASH = 'sha256:' + 'a' * 64
CASES = {
    'adaptive-readiness-request': dict(schemaVersion='14B.adaptive-readiness-request.1', operation='ready',
        campaign='local-fixture', token='00000000-0000-0000-0000-000000000001', dispatchHash=HASH),
    'adaptive-readiness-response': dict(schemaVersion='14B.adaptive-readiness-response.1', ready=False, dispatchHash=HASH, deadline=1234),
    'adaptive-worker-runtime': dict(schemaVersion='14B.adaptive-worker-runtime.1', pins={n:HASH for n in
        ['AdaptiveRho.Worker.dll', 'AdaptiveRho.Parallel.dll', 'AdaptiveRho.Worker.deps.json', 'AdaptiveRho.Worker.runtimeconfig.json']}),
}

@pytest.mark.parametrize('name', CASES)
def test_valid_and_closed(name):
    schema = json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    validator.validate(CASES[name])
    bad = {**CASES[name], 'untrusted': True}
    with pytest.raises(ValidationError):
        validator.validate(bad)
    for field in CASES[name]:
        bad = copy.deepcopy(CASES[name])
        del bad[field]
        with pytest.raises(ValidationError):
            validator.validate(bad)

@pytest.mark.parametrize('name,field,value', [
    ('adaptive-readiness-request', 'operation', 'bootstrap'),
    ('adaptive-readiness-request', 'token', '../escape'),
    ('adaptive-readiness-response', 'ready', 1),
    ('adaptive-readiness-response', 'deadline', 0),
    ('adaptive-worker-runtime', 'pins', {'../escape.dll':HASH}),
])
def test_reject_bad_boundary(name, field, value):
    validator = Draft202012Validator(json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text()))
    with pytest.raises(ValidationError):
        validator.validate({**CASES[name], field:value})
