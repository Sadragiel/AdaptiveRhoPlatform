import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
H = 'sha256:'+'a'*64
FILES = ('lineage.json', 'source.json', 'create-request.json', 'initial-session.json', 'admission-intent.json',
         'controller-scope.json', 'gateway-scope.json', 'watchdog-scope.json', 'controller-workflow.json', 'finalization-scope.json')
MANIFEST = dict(schemaVersion='14B.adaptive-preparation.1', campaign='adaptive-fixture', parentCampaign='v2-fixture',
                parentDigest=H, initialSessionHash=H, intentHash=H, controllerHash=H, gatewayHash=H, watchdogHash=H,
                inventory={n: dict(sha256=H, bytes=100) for n in FILES}, funded=False, launchAuthorized=False,
                requiresFreshFinancialApproval=True, maximumScheduleSeconds=254)


def validator():
    schema = json.loads((ROOT/'schemas/v14b/adaptive-preparation.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def test_closed_manifest_and_exact_inventory():
    v = validator()
    v.validate(MANIFEST)
    for key in MANIFEST:
        bad = copy.deepcopy(MANIFEST)
        del bad[key]
        with pytest.raises(ValidationError):
            v.validate(bad)
    for key in FILES:
        bad = copy.deepcopy(MANIFEST)
        del bad['inventory'][key]
        with pytest.raises(ValidationError):
            v.validate(bad)


@pytest.mark.parametrize('field,value', [('funded', True), ('launchAuthorized', True), ('requiresFreshFinancialApproval', False),
                                      ('maximumScheduleSeconds', 0), ('maximumScheduleSeconds', 3601),
                                      ('intentHash', H+'\n'), ('allowDeploy', True)])
def test_preparation_cannot_become_authority(field, value):
    with pytest.raises(ValidationError):
        validator().validate({**MANIFEST, field: value})
