"""Structural dispatch schema; task/epoch/grant cross-checks run in TS/C# tests."""
import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "schemas/v14b/adaptive-task-dispatch.schema.json").read_text(encoding="utf-8"))
ACCOUNT = "0" * 12  # Synthetic, not a user's account.
HASH = "sha256:" + "a" * 64
EXAMPLE = {
    "schemaVersion": "14B.adaptive-dispatch.1", "campaign": "fixture", "token": "00000000-0000-0000-0000-000000000001",
    "fence": 1, "planHash": HASH, "epochId": "epoch1", "experimentId": "fixture-epoch1",
    "configurationHash": HASH, "executionProfileHash": HASH, "partition": 0, "logicalPartitions": 2,
    "runtime": {
        "cluster": f"arn:aws:ecs:us-east-1:{ACCOUNT}:cluster/adaptive-rho-dev-execution",
        "taskDefinition": f"arn:aws:ecs:us-east-1:{ACCOUNT}:task-definition/adaptive-rho-dev-adaptive-execution:1",
        "imageDigest": HASH, "codeRevision": "b" * 40, "workerDllSha256": HASH,
        "taskRole": f"arn:aws:iam::{ACCOUNT}:role/adaptive-rho-dev-adaptive-worker",
        "executionRole": f"arn:aws:iam::{ACCOUNT}:role/adaptive-rho-dev-adaptive-task-execution",
        "subnetIds": ["subnet-12345678"], "securityGroupId": "sg-12345678",
        "bucket": f"adaptive-rho-dev-artifacts-{ACCOUNT}-us-east-1", "taskSeconds": 60, "stopGraceSeconds": 30,
    },
    "input": {"key": "adaptive/fixture/epoch1/inputs/" + "a" * 64 + ".json", "version": "fixture-version", "sha256": HASH, "bytes": 200},
    "deadline": 2000,
}


def test_schema_accepts_frozen_shape():
    Draft202012Validator.check_schema(SCHEMA)
    Draft202012Validator(SCHEMA).validate(EXAMPLE)


@pytest.mark.parametrize("path", [(k,) for k in EXAMPLE] + [("runtime", k) for k in EXAMPLE["runtime"]] + [("input", k) for k in EXAMPLE["input"]])
def test_all_dispatch_fields_are_required(path):
    item = copy.deepcopy(EXAMPLE)
    target = item if len(path) == 1 else item[path[0]]
    del target[path[-1]]
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(item)


@pytest.mark.parametrize("field,value", [("taskSeconds", 601), ("stopGraceSeconds", 121),
    ("taskDefinition", "unpinned-latest"), ("imageDigest", "latest"), ("bucket", "foreign"),
    ("subnetIds", ["subnet-12345678"] * 2), ("unknown", True)])
def test_runtime_bounds(field, value):
    item = copy.deepcopy(EXAMPLE)
    item["runtime"][field] = value
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(item)


def test_logical_partition_bounds():
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(EXAMPLE | {"partition": 1, "logicalPartitions": 1})
