import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator,ValidationError
from referencing import Registry,Resource
from test_adaptive_dispatch_schema import EXAMPLE,HASH

ROOT=Path(__file__).resolve().parents[2]
DISPATCH=json.loads((ROOT/'schemas/v14b/adaptive-task-dispatch.schema.json').read_text())
REGISTRY=Registry().with_resource(DISPATCH['$id'],Resource.from_contents(DISPATCH))
SCHEMA=json.loads((ROOT/'schemas/v14b/adaptive-controller-scope.schema.json').read_text())
VALIDATOR=Draft202012Validator(SCHEMA,registry=REGISTRY)
SCOPE=dict(schemaVersion='14B.adaptive-controller-scope.1',campaign='fixture',grantHash=HASH,initialSessionHash=HASH,
    runtime=EXAMPLE['runtime'],runtimeInventoryHash=HASH,sourceBundleHash=HASH,sourceExperimentId='fixture',configurationHash=HASH,
    functionArn='arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-adaptive-controller:1',functionVersion='1',
    executionArn='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-adaptive-controller:fixture',
    maximumSamples=16,progressIntervalMilliseconds=1000,deadline=2000,maximumTicks=16,maximumStarts=8,maximumWorkers=2,
    cost=dict(evidenceHash=HASH,fixedMicroUsd=100,perTickMicroUsd=10,perStartMicroUsd=100,maximumMicroUsd=10000))

def test_controller_scope_closed_shape():
    Draft202012Validator.check_schema(SCHEMA);VALIDATOR.validate(SCOPE)

@pytest.mark.parametrize('field',list(SCOPE))
def test_every_binding_required(field):
    value=copy.deepcopy(SCOPE);del value[field]
    with pytest.raises(ValidationError):VALIDATOR.validate(value)

@pytest.mark.parametrize('field,value',[('maximumTicks',129),('maximumStarts',17),('maximumWorkers',3),('functionVersion','$LATEST'),
    ('functionVersion','1\n'),('sourceBundleHash','latest'),('endpoint','https://foreign')])
def test_unbound_scope_rejected(field,value):
    altered=copy.deepcopy(SCOPE);altered[field]=value
    with pytest.raises(ValidationError):VALIDATOR.validate(altered)


@pytest.mark.parametrize('replayed',[None,False,True])
def test_stored_and_returned_tick_result_share_explicit_replay_contract(replayed):
    schema=json.loads((ROOT/'schemas/v14b/adaptive-tick-result.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    value=dict(schemaVersion='14B.adaptive-tick-result.1',campaign='fixture',sequence=0,status='progress',
        beforeHash=HASH,afterHash=HASH,estimatedCostMicroUsd=100,costEvidenceHash=HASH,reservationIsBilledCost=False)
    if replayed is not None:value['replayed']=replayed
    Draft202012Validator(schema,registry=REGISTRY).validate(value)
