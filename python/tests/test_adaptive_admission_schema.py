"""Structural contract only; financial freshness and byte pins are host checks."""
import json
from pathlib import Path
import pytest
from jsonschema import Draft202012Validator, ValidationError

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT/'schemas/v14b/adaptive-admission-review.schema.json').read_text())
VALIDATE = Draft202012Validator(SCHEMA)


def review():
    return dict(schemaVersion='14B.adaptive-admission-review.1', preparationHash='sha256:'+'a'*64,
                bindingHash='sha256:'+'b'*64, budgetPlanHash='sha256:'+'c'*64,
                financialEvidenceHash='sha256:'+'d'*64, month='2026-09', observedAt=1789570000,
                expiresAt=1789571000, observedAccountCostMicroUsd=0,
                parentReservedMicroUsd=1000, maximumAdditionalMicroUsd=100000)


def test_review_schema_is_closed_and_valid():
    Draft202012Validator.check_schema(SCHEMA)
    VALIDATE.validate(review())


@pytest.mark.parametrize('key,value', [
    ('launchAuthorized', True), ('schemaVersion', '14B.adaptive-admission-review.2'),
    ('preparationHash', 'sha256:'+'a'*64+'\n'), ('bindingHash', 'mutable'),
    ('observedAt', -1), ('expiresAt', 0), ('month', '2026-13'),
    ('observedAccountCostMicroUsd', 20000001), ('maximumAdditionalMicroUsd', 1000001),
    ('parentReservedMicroUsd', 0), ('maximumAdditionalMicroUsd', 0.5),
])
def test_review_rejects_unknown_or_unbounded(key, value):
    v = review()
    v[key] = value
    with pytest.raises(ValidationError):
        VALIDATE.validate(v)


def test_every_review_field_required():
    for key in review():
        v = review()
        del v[key]
        with pytest.raises(ValidationError):
            VALIDATE.validate(v)
