import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
H = 'sha256:'+'a'*64
BINDING = dict(schemaVersion='14B.adaptive-parent-binding.1', parentCampaign='v2-parent', configurationHash=H,
               parentDigest=H, parentRevision=4, adaptiveCampaign='adaptive-test', grantHash=H,
               initialSessionHash=H, lineageHash=H, runtimeHash=H, runtimeInventoryHash=H, validatorSourceHash=H,
               inputDigest=H, workflowExecutionArn='arn:aws:states:us-east-1:000000000000:execution:adaptive-rho-dev-scientific-v2:test',
               producerImageDigest=H, deadline=3000, executionEnvironment='local-simulation')


def validator():
    schema = json.loads((ROOT/'schemas/v14b/adaptive-parent-binding.schema.json').read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def test_closed_binding_has_no_launch_or_funding_switch():
    v = validator()
    v.validate(BINDING)
    for name in BINDING:
        bad = copy.deepcopy(BINDING)
        del bad[name]
        with pytest.raises(ValidationError):
            v.validate(bad)
    for name in ['funded', 'launchAuthorized', 'taskToken', 'task_token']:
        with pytest.raises(ValidationError):
            v.validate({**BINDING, name: True})


@pytest.mark.parametrize('name,value', [('executionEnvironment', 'production'), ('parentRevision', -1),
                                      ('parentRevision', 1.5), ('deadline', 0), ('grantHash', H+'\n'),
                                      ('parentCampaign', 'v2-parent\n'), ('adaptiveCampaign', 'adaptive-test\n'),
                                      ('workflowExecutionArn', BINDING['workflowExecutionArn']+'\n'),
                                      ('workflowExecutionArn', BINDING['workflowExecutionArn'].replace('us-east-1', 'us-west-2'))])
def test_binding_rejects_unbounded_or_wrong_identity(name, value):
    with pytest.raises(ValidationError):
        validator().validate({**BINDING, name: value})
