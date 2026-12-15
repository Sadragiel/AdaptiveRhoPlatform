"""Offline structural schemas; not proof of semantic admission or deployment."""
import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[2]
SCHEMAS = [json.loads((ROOT/'schemas/v14b'/name).read_text()) for name in
           ('adaptive-task-dispatch.schema.json', 'adaptive-host-profiles.schema.json')]
REGISTRY = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in SCHEMAS)
VALIDATOR = Draft202012Validator(SCHEMAS[1], registry=REGISTRY)
PIN = 'sha256:'+'a'*64


def profiles():
    runtime = dict(cluster='arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',
                   taskDefinition='arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-adaptive-execution:1',
                   imageDigest=PIN, codeRevision='a'*40, workerDllSha256=PIN,
                   taskRole='arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-worker',
                   executionRole='arn:aws:iam::000000000000:role/adaptive-rho-dev-adaptive-task-execution',
                   subnetIds=['subnet-12345678'], securityGroupId='sg-12345678',
                   bucket='adaptive-rho-dev-artifacts-000000000000-us-east-1', taskSeconds=60, stopGraceSeconds=1)
    return [dict(schemaVersion='14B.adaptive-registry-profile.1', parentCampaign='v2-local', adaptiveCampaign='adaptive-local',
                 runtime=runtime, runtimeInventoryHash=PIN, validatorSourceHash=PIN, executionEnvironment='local-simulation',
                 controller=dict(functionVersion='1', executionName='local'),
                 gateway=dict(roleId='AROA'+'A'*17, functionVersion='1', urlDomain='local.lambda-url.us-east-1.on.aws'),
                 watchdog=dict(functionVersion='1')),
            dict(schemaVersion='14B.adaptive-completion-profile.1', account='000000000000', parents=['v2-local'],
                 producerImageDigest=PIN, runtimeHash=PIN, runtimeInventoryHash=PIN, validatorSourceHash=PIN, executionEnvironment='local-simulation')]


def test_profiles_closed_required_and_valid():
    for s in SCHEMAS:
        Draft202012Validator.check_schema(s)
    for p in profiles():
        VALIDATOR.validate(p)
        for k in p:
            bad = copy.deepcopy(p)
            del bad[k]
            with pytest.raises(ValidationError):
                VALIDATOR.validate(bad)


@pytest.mark.parametrize('key,value', [('extra', True), ('validatorSourceHash', 'latest'),
    ('runtimeInventoryHash', PIN+'\n'), ('executionEnvironment', 'test')])
def test_both_profiles_refuse_unknown_and_unbounded(key, value):
    for p in profiles():
        p[key] = value
        with pytest.raises(ValidationError):
            VALIDATOR.validate(p)


@pytest.mark.parametrize('path,value', [('parentCampaign', 'v2-other\n'), ('controller.functionVersion', '$LATEST'),
    ('gateway.roleId', 'IAM-user'), ('gateway.urlDomain', 'localhost'), ('watchdog.functionVersion', '0'),
    ('runtime.taskSeconds', 601), ('controller.executionName', 'arbitrary/name')])
def test_registry_profile_refuses_changed_boundary(path, value):
    p = profiles()[0]
    parts = path.split('.')
    target = p
    for part in parts[:-1]:
        target = target[part]
    target[parts[-1]] = value
    with pytest.raises(ValidationError):
        VALIDATOR.validate(p)


@pytest.mark.parametrize('parents', [[], ['v2-local']*2, ['v2-other\n'], ['v2-'+str(i) for i in range(5)]])
def test_completion_parent_allowlist_bounded(parents):
    p = profiles()[1]
    p['parents'] = parents
    with pytest.raises(ValidationError):
        VALIDATOR.validate(p)
