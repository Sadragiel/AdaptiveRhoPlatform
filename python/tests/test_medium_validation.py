"""Coverage for the exact synthetic medium qualification cohort and receipts."""

import hashlib
import json
from dataclasses import replace

import pytest

from adaptive_rho.pilot.medium_validation import (
    PROFILE, OutcomeBinding, checked_json, validate_context, validate_increments, verify_outcome,
)
from adaptive_rho.spectral.evaluator import add, multiply


EXPECTED = "sha256:19a3c2c7b4b4ad2f283f11e5bd3a53df93d4feb75e9befc99032f137956ebc2d"


def sha(raw):
    return "sha256:" + hashlib.sha256(raw).hexdigest()


@pytest.fixture(scope="module")
def cohort():
    return {
        60: fixture("local-medium-36-60", 166146323731, 41536580933, (61090080668, 88342143401),
                    (63999258606, 26714016407)),
        59: fixture("local-medium-40-59", 2469736892107, 617434223027, (2129872694715, 139698197490),
                    (922641943990, 550782687342)),
    }


def fixture(identifier, p, q, generator, target):
    return {"a": "1", "b": "0", "cofactor": "4", "context_id": identifier, "field_bits": p.bit_length(),
            "full_curve_order": str(p + 1), "generator": point_as_json(generator), "model_mode": "weierstrass",
            "modulus": str(p), "split": "test", "subgroup_order": str(q), "target": point_as_json(target)}


def point_as_json(point):
    return dict(zip(("x", "y"), map(str, point), strict=True))


@pytest.mark.parametrize("index", (60, 59))
def test_positive_receipts_and_work_limits(cohort, index):
    ctx, binding, outcome = synthetic_case(cohort[index])
    assert submit(ctx, binding, outcome) == "solved"
    for status in ("timeout", "work_limit", "budget_stop", "error", "uninformative"):
        assert submit(ctx, binding, outcome | {"status": status, "discrete_log": None}) == status
    assert submit(ctx, binding, outcome | {"status": "throughput_complete", "discrete_log": None,
                                         "transitions": binding.max_transitions}) == "throughput_complete"


def synthetic_case(doc):
    original = validate_context(doc)
    k = original.q - 47
    target = multiply(original.generator, k, original.p, 1)
    ctx = validate_context(doc | {"target": point_as_json(target)})
    binding = OutcomeBinding("qualification-only-a", "test-unit", EXPECTED, "sha256:" + "a" * 64,
                             "synthetic-version-1", "", 1 << 18)
    row = {"schema_version": PROFILE, "campaign_id": binding.campaign_id, "unit_id": binding.unit_id,
           "context_id": ctx.context_id, "manifest_sha256": EXPECTED, "context_sha256": ctx.sha256,
           "configuration_sha256": binding.configuration_sha256, "status": "solved", "transitions": 87,
           "discrete_log": str(k)}
    return ctx, binding, row


def submit(ctx, binding, row, version=None):
    content = json.dumps(row).encode()
    return verify_outcome(ctx, replace(binding, object_sha256=sha(content)), content, version or binding.object_version)


@pytest.mark.parametrize("changes", [
    {"discrete_log": "7"}, {"discrete_log": "007"}, {"discrete_log": "0"}, {"discrete_log": 7},
    {"transitions": 0}, {"transitions": True}, {"transitions": (1 << 18) + 1}, {"transitions": -1},
    {"status": "timeout"}, {"status": "throughput_complete", "discrete_log": None},
    {"status": "unknown"}, {"status": []}, {"schema_version": "pilot.1"}, {"campaign_id": "historical"},
    {"unit_id": "wrong-unit"}, {"context_id": "local-medium-36-60"}, {"context_sha256": "sha256:" + "1" * 64},
    {"manifest_sha256": "sha256:" + "2" * 64}, {"configuration_sha256": "sha256:" + "3" * 64}, {"extra": 0},
])
def test_reject_rebound_or_malformed_worker_result(cohort, changes):
    ctx, binding, row = synthetic_case(cohort[59])
    with pytest.raises(ValueError):
        submit(ctx, binding, row | changes)


def test_reject_object_sha_version_and_size(cohort):
    ctx, binding, row = synthetic_case(cohort[59])
    raw = json.dumps(row).encode()
    with pytest.raises(ValueError, match="SHA-256"):
        verify_outcome(ctx, replace(binding, object_sha256="sha256:" + "0" * 64), raw, binding.object_version)
    with pytest.raises(ValueError, match="VersionId"):
        submit(ctx, binding, row, "different-version")
    with pytest.raises(ValueError, match="VersionId"):
        submit(ctx, replace(binding, object_version="null"), row)
    with pytest.raises(ValueError, match="transition limit"):
        submit(ctx, replace(binding, max_transitions=10**12), row)
    large = b"{}" + b" " * 131072
    with pytest.raises(ValueError, match="size"):
        checked_json(large, sha(large))
    duplicate = b'{"schema_version":1,"schema_version":2}'
    with pytest.raises(ValueError, match="duplicate"):
        checked_json(duplicate, sha(duplicate))


@pytest.mark.parametrize("changes", [
    {"subgroup_order": "617434223025", "modulus": "2469736892099", "full_curve_order": "2469736892100"},
    {"subgroup_order": "617434223029"}, {"modulus": "2469736892111"}, {"full_curve_order": "2469736892107"},
    {"field_bits": 41}, {"context_id": "local-medium-39-59"}, {"cofactor": "1"}, {"a": "0"}, {"split": "train"},
    {"generator": None}, {"target": {"x": "0", "y": "0"}}, {"target": {"x": "1", "y": "1"}},
    {"target": {"x": "2469736892107", "y": "0"}}, {"validation_scalar": "100"},
])
def test_reject_forged_field_order_and_points(cohort, changes):
    with pytest.raises(ValueError):
        validate_context(cohort[59] | changes)


@pytest.mark.parametrize("index", (60, 59))
def test_increments_check_point_coefficient_equation(cohort, index):
    ctx = validate_context(cohort[index])
    rows = [{"alpha": str(a), "beta": str(b), **point_as_json(add(multiply(ctx.generator, a, ctx.p, 1),
            multiply(ctx.target, b, ctx.p, 1), ctx.p, 1))} for a, b in [(i + 2, i * i + 1) for i in range(8)]]
    validate_increments(ctx, rows)
    with pytest.raises(ValueError, match="binding"):
        validate_increments(ctx, [rows[0] | {"alpha": "1"}, *rows[1:]])
    with pytest.raises(ValueError, match="binding"):
        validate_increments(ctx, [rows[1], *rows[1:]])
