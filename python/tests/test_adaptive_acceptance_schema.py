import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[2]
H = 'sha256:' + 'a' * 64
TOKEN = '00000000-0000-0000-0000-000000000001'
FILE = dict(key='adaptive/local/initial/input.json', version='v1', sha256=H, bytes=100)
EQUATION = dict(schemaVersion='14B.adaptive-equation.1', inputHash=H, resultHash=H, contextId='fixture',
                datasetSplit='train', regime='bounded-weierstrass-pq4096', equationVerified=True, discreteLog='203')
RECEIPT = dict(schemaVersion='14B.adaptive-acceptance.1', campaign='local', token=TOKEN, fence=1, epochId='initial',
               planHash=H, partition=0, logicalPartitions=1, experimentId='fixture', configurationHash=H,
               executionProfileHash=H, dispatchHash=H,
               taskId='arn:aws:ecs:us-east-1:'+'0'*12+':task/adaptive-rho-dev-execution/'+'1'*32,
               assignmentHash=H, runtimeInventoryHash=H, input=FILE, result=FILE, finalObservationHash=H,
               validatorSourceHash=H, equation=EQUATION)
ATTEMPT = dict(token=TOKEN, fence=1, epochId='initial', planHash=H, partition=0, taskId=RECEIPT['taskId'],
               outcome='completed', stopped=True, reservedMicroUsd=100, terminalEvidenceHash=H, acceptance=RECEIPT)
REPORT = dict(schemaVersion='14B.adaptive-campaign-report.1', campaign='local', sessionHash=H, status='completed',
              logicalPartitions=1, attempts=[ATTEMPT], epochs=[dict(epochId='initial', completed=True, reason='verified', attemptTokens=[TOKEN])],
              reservedMicroUsd=100, reservationIsBilledCost=False, activeReservations=0)


def validators():
    schemas = {name: json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text())
               for name in ('adaptive-equation', 'adaptive-acceptance', 'adaptive-campaign-report')}
    registry = Registry().with_resources((schema['$id'], Resource.from_contents(schema)) for schema in schemas.values())
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)
    return {name: Draft202012Validator(schema, registry=registry) for name, schema in schemas.items()}


@pytest.mark.parametrize('name,value', [('adaptive-equation', EQUATION), ('adaptive-acceptance', RECEIPT), ('adaptive-campaign-report', REPORT)])
def test_strict_shapes(name, value):
    v = validators()[name]
    v.validate(value)
    for key in value:
        bad = copy.deepcopy(value)
        del bad[key]
        with pytest.raises(ValidationError):
            v.validate(bad)
    with pytest.raises(ValidationError):
        v.validate({**value, 'unexpected': True})


@pytest.mark.parametrize('key,value', [('fence', 0), ('fence', 17), ('logicalPartitions', 3), ('partition', 2),
                                     ('validatorSourceHash', H+'\n'), ('taskId', 'fake'), ('token', TOKEN+'\n'),
                                     ('result', {**FILE, 'version': 'null'})])
def test_invalid_acceptance(key, value):
    with pytest.raises(ValidationError):
        validators()['adaptive-acceptance'].validate({**RECEIPT, key: value})


def test_no_equation_and_failed_attempt_must_not_claim_success():
    v = validators()
    v['adaptive-equation'].validate({**EQUATION, 'equationVerified': False, 'discreteLog': None})
    with pytest.raises(ValidationError):
        v['adaptive-equation'].validate({**EQUATION, 'equationVerified': False})
    bad = copy.deepcopy(REPORT)
    bad['attempts'][0]['outcome'] = 'failed'
    with pytest.raises(ValidationError):
        v['adaptive-campaign-report'].validate(bad)
    bad['attempts'][0]['acceptance'] = None
    v['adaptive-campaign-report'].validate(bad)


@pytest.mark.parametrize('key,value', [('activeReservations', 1), ('reservationIsBilledCost', True), ('reservedMicroUsd', -1),
                                     ('attempts', [ATTEMPT]*17), ('epochs', []), ('logicalPartitions', 0)])
def test_invalid_terminal_report(key, value):
    with pytest.raises(ValidationError):
        validators()['adaptive-campaign-report'].validate({**REPORT, key: value})
