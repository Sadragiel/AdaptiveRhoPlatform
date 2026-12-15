import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator,ValidationError
from test_adaptive_controller_schema import REGISTRY,SCOPE

ROOT=Path(__file__).resolve().parents[2]
def validator(kind):
    schema=json.loads((ROOT/f'schemas/v14b/adaptive-watchdog-{kind}.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema,registry=REGISTRY)

S=dict(schemaVersion='14B.adaptive-watchdog-scope.1',cluster=SCOPE['runtime']['cluster'],
    functionArn=SCOPE['functionArn'].replace('controller','watchdog'),functionVersion='1',
    campaigns=[{k:SCOPE[k] for k in ('campaign','grantHash','initialSessionHash','runtime')}])

def test_watchdog_scope_shape():validator('scope').validate(S)

@pytest.mark.parametrize('field',list(S))
def test_each_watchdog_binding_required(field):
    value=copy.deepcopy(S);del value[field]
    with pytest.raises(ValidationError):validator('scope').validate(value)

@pytest.mark.parametrize('key,value',[('campaigns',[]),('functionVersion','$LATEST'),('functionVersion','1\n'),('endpoint','foreign')])
def test_watchdog_scope_rejects_unbound_inputs(key,value):
    altered=copy.deepcopy(S);altered[key]=value
    with pytest.raises(ValidationError):validator('scope').validate(altered)

def test_request_cannot_choose_campaign_or_action():
    event={'schemaVersion':'14B.adaptive-watchdog-request.1'};validator('request').validate(event)
    with pytest.raises(ValidationError):validator('request').validate({**event,'action':'launch'})

def test_watchdog_result_shape():
    validator('result').validate(dict(schemaVersion='14B.adaptive-watchdog-result.1',inspected=1,stopRequested=[],
        reconciledUnlisted=0,healthyAt=1000,sdkCalls=8,scopeHash=SCOPE['grantHash']))
