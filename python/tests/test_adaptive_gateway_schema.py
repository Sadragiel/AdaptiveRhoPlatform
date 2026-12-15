import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
H = 'sha256:'+'a'*64
REQUEST = dict(schemaVersion='14B.adaptive-gateway-request.1', campaign='local',
               token='00000000-0000-0000-0000-000000000001', dispatchHash=H, operation='bootstrap')
BOOTSTRAP = dict(schemaVersion='14B.adaptive-bootstrap.1', dispatch='{}', session='{}',
                 taskId='arn:aws:ecs:us-east-1:'+'0'*12+':task/adaptive-rho-dev-execution/'+'1'*32,
                 progressIntervalMilliseconds=100, maximumSamples=128)


def validator(name):
    schema = json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


@pytest.mark.parametrize('value', [REQUEST, {**REQUEST, 'operation': 'guard'}, {**REQUEST, 'operation': 'progress', 'canonical': '{}'}])
def test_gateway_request_shapes(value):
    v = validator('adaptive-gateway-request')
    v.validate(value)
    for key in value:
        bad = copy.deepcopy(value)
        del bad[key]
        with pytest.raises(ValidationError):
            v.validate(bad)


@pytest.mark.parametrize('change', [dict(taskId='body-identity'), dict(operation='start-task'), dict(canonical='{}'),
                                  dict(operation='progress'), dict(dispatchHash=H+'\n'), dict(campaign='../escape')])
def test_gateway_request_negative(change):
    with pytest.raises(ValidationError):
        validator('adaptive-gateway-request').validate({**REQUEST, **change})


def test_bootstrap_bounds_and_responses():
    v = validator('adaptive-bootstrap')
    v.validate(BOOTSTRAP)
    for change in (dict(maximumSamples=129), dict(progressIntervalMilliseconds=99), dict(taskId='fake'), dict(extra=1)):
        with pytest.raises(ValidationError):
            v.validate({**BOOTSTRAP, **change})
    response = validator('adaptive-gateway-response')
    for fields in (dict(bootstrap='{}'), dict(acknowledgedHash=H), dict(dispatchHash=H, deadline=2000)):
        response.validate(dict(schemaVersion='14B.adaptive-gateway-response.1', **fields))
    with pytest.raises(ValidationError):
        response.validate(dict(schemaVersion='14B.adaptive-gateway-response.1', bootstrap='{}', acknowledgedHash=H))
