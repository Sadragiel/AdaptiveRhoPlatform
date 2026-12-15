"""Structural schema and canonical fixture checks; no cloud access or experiments."""
import hashlib
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "schemas/v14b/epoch-work-plan.schema.json").read_text(encoding="utf-8"))
EXAMPLE = json.loads((ROOT / "schemas/examples/v14b/epoch-work-plan.example.json").read_text(encoding="utf-8"))


def test_schema_and_shared_canonical_fixture():
    Draft202012Validator.check_schema(SCHEMA)
    Draft202012Validator(SCHEMA).validate(EXAMPLE)
    expected = json.loads((ROOT / "schemas/examples/v14b/epoch-work-plan.expected.json").read_text(encoding="utf-8"))
    canonical = json.dumps(EXAMPLE, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    assert "sha256:" + hashlib.sha256(canonical).hexdigest() == expected["wire_hash"]


@pytest.mark.parametrize("change", [
    {"extra": 1}, {"campaign_id": "newline\n"}, {"campaign_id": "кирилиця"},
    {"maximum_total_starts": 4}, {"maximum_concurrent_workers": 1},
    {"logical_partitions": 1}, {"maximum_total_starts": 1},
    {"deadline_unix_seconds": 9007199254740992}, {"desired_workers": 1.5},
    {"configuration_hash": EXAMPLE["configuration_hash"] + "\n"},
])
def test_schema_rejects_invalid_fields_and_cross_field_bounds(change):
    with pytest.raises(ValidationError):
        Draft202012Validator(SCHEMA).validate(EXAMPLE | change)
