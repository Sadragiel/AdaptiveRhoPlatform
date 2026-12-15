"""Host manifests are deployment inputs, never worker-selected configuration."""
import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource
from test_adaptive_dispatch_schema import EXAMPLE, HASH

ROOT = Path(__file__).resolve().parents[2]
DISPATCH = json.loads((ROOT/'schemas/v14b/adaptive-task-dispatch.schema.json').read_text(encoding='utf-8'))
REGISTRY = Registry().with_resource(DISPATCH['$id'], Resource.from_contents(DISPATCH))


def validator(name):
    schema = json.loads((ROOT/'schemas/v14b'/name).read_text(encoding='utf-8'))
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema, registry=REGISTRY)


RUNTIME = {
    'schemaVersion':'14B.adaptive-host-runtime.1',
    'controllerPins':dict.fromkeys(['AdaptiveRho.Cli.dll','AdaptiveRho.Parallel.dll','AdaptiveRho.Cli.deps.json','AdaptiveRho.Cli.runtimeconfig.json'], HASH),
    'equationPins':dict.fromkeys(['scripts/adaptive_result_equation.py','adaptive_rho/__init__.py','adaptive_rho/adaptive_result_equation.py','adaptive_rho/scientific_semantic_validator_v2.py'], HASH),
}
SCOPE = {
    'schemaVersion':'14B.adaptive-gateway-scope.1', 'campaign':'fixture', 'grantHash':HASH,
    'maximumSamples':16, 'progressIntervalMilliseconds':1000,
    'identity':{'runtime':EXAMPLE['runtime'], 'roleId':'AROA'+'A'*17,
                'functionAliasArn':'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-gateway:worker-ingress',
                'functionVersion':'1', 'urlDomain':'fixture.lambda-url.us-east-1.on.aws'},
}


def test_closed_host_schemas_accept_pinned_shapes():
    validator('adaptive-host-runtime.schema.json').validate(RUNTIME)
    validator('adaptive-gateway-scope.schema.json').validate(SCOPE)


@pytest.mark.parametrize('section,key,value', [
    ('controllerPins','../../foreign.dll',HASH), ('controllerPins','AdaptiveRho.Cli.dll','latest'),
    ('equationPins','foreign.py',HASH), ('equationPins','scripts/adaptive_result_equation.py',HASH+'\n'),
])
def test_runtime_rejects_unpinned_or_foreign_files(section,key,value):
    item=copy.deepcopy(RUNTIME);item[section][key]=value
    with pytest.raises(ValidationError): validator('adaptive-host-runtime.schema.json').validate(item)


@pytest.mark.parametrize('field,value', [('functionVersion','$LATEST'),('functionVersion','1\n'),
    ('functionAliasArn',SCOPE['identity']['functionAliasArn']+'\n'),('urlDomain','foreign.example'),
    ('urlDomain',SCOPE['identity']['urlDomain']+'\n'),('roleId','AROA'+'a'*17)])
def test_scope_rejects_unbound_identity(field,value):
    item=copy.deepcopy(SCOPE);item['identity'][field]=value
    with pytest.raises(ValidationError): validator('adaptive-gateway-scope.schema.json').validate(item)


@pytest.mark.parametrize('field,value', [('maximumSamples',129),('progressIntervalMilliseconds',99),('endpoint','https://foreign'),('grantHash','latest')])
def test_scope_rejects_unbounded_or_event_selected_settings(field,value):
    item=copy.deepcopy(SCOPE);item[field]=value
    with pytest.raises(ValidationError): validator('adaptive-gateway-scope.schema.json').validate(item)
