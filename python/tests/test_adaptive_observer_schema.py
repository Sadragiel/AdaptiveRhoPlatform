import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[2]
HASH = 'sha256:' + 'a' * 64
SCHEMAS = [json.loads((ROOT / f'schemas/v14b/{name}.schema.json').read_text())
           for name in ('adaptive-observer-pass', 'adaptive-telemetry-round')]
REGISTRY = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in SCHEMAS)
VALIDATOR = Draft202012Validator(SCHEMAS[0], registry=REGISTRY)
COMMAND = dict(RequestId='inbox-' + 'b' * 64, ExpectedRevision=2, Operation='observe',
               ExpectedPlanHash=HASH, NowUnixSeconds=1000, ExecutionProfileHash=HASH,
               Observation=dict(SchemaVersion='14B.telemetry-round.1', ObservedAtUnixMilliseconds=1000000,
                                EstimatedCostUsd=0, Reports=[]))
BASE = dict(schemaVersion='14B.adaptive-observer-pass.1', campaign='fixture', status='waiting',
            beforeHash=HASH, afterHash=HASH, observedAt=1000000, estimatedCostMicroUsd=0, samples=[], command=None)


@pytest.mark.parametrize('status', ['waiting', 'idle', 'halted', 'draining', 'history-limited', 'applied', 'reconciled'])
def test_observer_receipt_closed_schema(status):
    Draft202012Validator.check_schema(SCHEMAS[0])
    row = {**BASE, 'status': status, 'command': COMMAND if status in ('applied', 'reconciled') else None}
    VALIDATOR.validate(row)
    for field in row:
        bad = copy.deepcopy(row)
        del bad[field]
        with pytest.raises(ValidationError):
            VALIDATOR.validate(bad)
    with pytest.raises(ValidationError):
        VALIDATOR.validate({**row, 'launch': True})


@pytest.mark.parametrize('change', [
    {'status': 'applied'}, {'command': COMMAND}, {'estimatedCostMicroUsd': -1},
    {'estimatedCostMicroUsd': 0.5}, {'estimatedCostMicroUsd': 10000001}, {'samples': [{}, {}, {}]},
    {'beforeHash': HASH + '\n'}, {'campaign': '../escape'},
    {'status': 'applied', 'command': {**COMMAND, 'Operation': 'reserve'}},
    {'status': 'applied', 'command': {**COMMAND, 'untrusted': True}},
])
def test_observer_rejects_invalid_receipts(change):
    with pytest.raises(ValidationError):
        VALIDATOR.validate({**BASE, **change})
