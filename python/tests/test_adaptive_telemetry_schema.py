"""Wire-shape parity; semantic scope/freshness is additionally enforced by C#."""
import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "schemas/v14b/adaptive-telemetry-round.schema.json").read_text(encoding="utf-8"))
EXAMPLE = json.loads((ROOT / "schemas/examples/v14b/adaptive-telemetry-round.example.json").read_text(encoding="utf-8"))


def test_round_schema_and_example():
    Draft202012Validator.check_schema(SCHEMA)
    Draft202012Validator(SCHEMA).validate(EXAMPLE)


@pytest.mark.parametrize("path", [
    ("SchemaVersion",), ("ObservedAtUnixMilliseconds",), ("EstimatedCostUsd",), ("Reports",),
    ("Reports", 0, "TaskId"), ("Reports", 0, "GeneratedAtUnixMilliseconds"), ("Reports", 0, "Progress"),
    *(("Reports", 0, "Progress", key) for key in EXAMPLE["Reports"][0]["Progress"]),
    *(("Reports", 0, "Progress", "Telemetry", key) for key in EXAMPLE["Reports"][0]["Progress"]["Telemetry"]),
])
def test_required_fields_cannot_default_to_zero(path):
    item = copy.deepcopy(EXAMPLE)
    cursor = item
    for key in path[:-1]:
        cursor = cursor[key]
    del cursor[path[-1]]
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(item)


@pytest.mark.parametrize("path,value", [
    (("extra",), True), (("ObservedAtUnixMilliseconds",), 9007199254740992),
    (("EstimatedCostUsd",), -1), (("Reports",), [EXAMPLE["Reports"][0]] * 3),
    (("Reports", 0, "Progress", "Telemetry", "Sequence"), 128),
    (("Reports", 0, "Progress", "Telemetry", "Steps"), -1),
    (("Reports", 0, "Progress", "Telemetry", "QueueCapacity"), 0),
    (("Reports", 0, "Progress", "Telemetry", "Final"), 1),
    (("Reports", 0, "Progress", "Telemetry", "extra"), 1),
])
def test_invalid_shape_rejected(path, value):
    item = copy.deepcopy(EXAMPLE)
    cursor = item
    for key in path[:-1]:
        cursor = cursor[key]
    cursor[path[-1]] = value
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(item)
