import copy
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource
from test_adaptive_acceptance_schema import REPORT, EQUATION, H, TOKEN

ROOT = Path(__file__).resolve().parents[2]
LINEAGE = dict(schemaVersion='14B.adaptive-scientific-lineage.1', campaign='v2-fixture',
               campaignConfigurationHash=H, campaignRevision=4, campaignDigest=H, deadline=3000,
               dependencies=[dict(stage=s, experiment_id='v2-fixture', configuration_hash=H,
                                  key='scientific/file.json', version_id='v1', sha256=H)
                             for s in ('generation', 'evaluation', 'training', 'selection')],
               policy='multi_criteria', modelHash=H, contextId='fixture', contextHash=H, policyHash=H,
               walkConfigurationHash=H, sourceBundleHash=H, sourceExperimentId='as-'+'a'*29, codeRevision='a'*40)
EXECUTION = dict(schemaVersion='14B.adaptive-scientific-execution.1', executionEnvironment='local-simulation',
                 lineage=LINEAGE, lineageHash=H, adaptiveCampaign='fixture', initialSessionHash=H,
                 runtimeHash=H, runtimeInventoryHash=H, validatorSourceHash=H, report=REPORT,
                 attestations=[dict(token=TOKEN, dispatchHash=H, taskId='synthetic-unit', outcome='completed', equation=EQUATION)],
                 equationVerified=True, discreteLog='203', billingVerified=False, metricsIndependentlyVerified=False)
REDUCTION = dict(schemaVersion='14B.adaptive-scientific-reduction.1', campaign='v2-fixture', campaignConfigurationHash=H,
                 adaptiveCampaign='fixture', executionHash=H, lineageHash=H, modelHash=H, contextId='fixture', datasetSplit='test',
                 policy='multi_criteria', walkConfigurationHash=H, executionEnvironment='local-simulation', attempts=1,
                 completedAttempts=1, failedAttempts=0, epochs=1, abortedEpochs=0, logicalPartitions=1, activeReservations=0,
                 reservedMicroUsd=100, reservationIsBilledCost=False, billingUsd=None, billingVerified=False,
                 equationVerified=True, discreteLog='203', comparativeSpeedup=None, metricsIndependentlyVerified=False)


def validators():
    names = ('adaptive-scientific-lineage', 'adaptive-scientific-execution', 'adaptive-scientific-reduction',
             'adaptive-campaign-report', 'adaptive-acceptance', 'adaptive-equation')
    schemas = {n: json.loads((ROOT/f'schemas/v14b/{n}.schema.json').read_text()) for n in names}
    registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in schemas.values())
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)
    return {n: Draft202012Validator(s, registry=registry) for n, s in schemas.items()}


@pytest.mark.parametrize('name,value', [('adaptive-scientific-lineage', LINEAGE), ('adaptive-scientific-execution', EXECUTION),
                                      ('adaptive-scientific-reduction', REDUCTION)])
def test_closed_shapes_required_fields_and_no_extra(name, value):
    v = validators()[name]
    v.validate(value)
    for field in value:
        bad = copy.deepcopy(value)
        del bad[field]
        with pytest.raises(ValidationError):
            v.validate(bad)
    with pytest.raises(ValidationError):
        v.validate({**value, 'allowLaunch': True})


@pytest.mark.parametrize('field,value', [('datasetSplit', 'train'), ('billingUsd', 0), ('billingVerified', True),
                                      ('comparativeSpeedup', 1.1), ('metricsIndependentlyVerified', True),
                                      ('activeReservations', 1), ('reservationIsBilledCost', True), ('attempts', 17),
                                      ('modelHash', H+'\n'), ('equationVerified', False)])
def test_summary_cannot_invent_billing_speedup_or_wrong_split(field, value):
    with pytest.raises(ValidationError):
        validators()['adaptive-scientific-reduction'].validate({**REDUCTION, field: value})


def test_ordered_ancestry_and_failed_attestation():
    v = validators()
    for refs in [LINEAGE['dependencies'][:-1], list(reversed(LINEAGE['dependencies']))]:
        with pytest.raises(ValidationError):
            v['adaptive-scientific-lineage'].validate({**LINEAGE, 'dependencies': refs})
    failed = copy.deepcopy(EXECUTION)
    failed['attestations'][0]['outcome'] = 'failed'
    with pytest.raises(ValidationError):
        v['adaptive-scientific-execution'].validate(failed)
    failed['attestations'][0]['equation'] = None
    v['adaptive-scientific-execution'].validate(failed)  # Shape only; cross-record semantics checked by trusted TS finalizer.
