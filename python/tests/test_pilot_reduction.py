import json
import pytest
from adaptive_rho.pilot.reduction import build

def test_reduction_rejects_duplicate_or_incomplete_shards_before_analysis(tmp_path):
    project=tmp_path;primary=project/"artifacts/primary";ablations=project/"artifacts/ablations"
    primary.mkdir(parents=True);ablations.mkdir()
    (primary/"series-plan.json").write_text(json.dumps([{"unit_id":"u1"}]))
    (ablations/"series-plan.json").write_text(json.dumps([{"unit_id":"u2"}]))
    a=project/"artifacts/a.json";b=project/"artifacts/b.json"
    row={"unit_id":"u1"};a.write_text(json.dumps([row]));b.write_text(json.dumps([row]))
    with pytest.raises(ValueError,match="duplicate"):
        build(project,primary,ablations,[a,b],project/"artifacts/out",{})

def test_commissioning_quote_checks_capsule_bound_identity_and_amount():
    from adaptive_rho.pilot.cost_contract import check_commissioning_cost

    campaign = "v2-pilot-test"
    digest = "sha256:" + "a" * 64
    quote = {
        "schema_version": "pilot-cost-estimate.2", "campaign": campaign,
        "profile_hash": digest, "timing_profile_sha256": digest,
        "source_envelope_sha256": digest, "pilot_reservation_micro_usd": 907860,
        "maximum_micro_usd": 1000000, "billing_verified": False,
        "short_worker_seconds": 420,
    }
    check_commissioning_cost(quote, campaign, digest)
    for change in (
        {"profile_hash": "sha256:" + "b" * 64},
        {"campaign": campaign + "-foreign"},
        {"billing_verified": True},
        {"pilot_reservation_micro_usd": 1000001},
        {"maximum_micro_usd": 1000001},
        {"pilot_reservation_micro_usd": True},
        {"short_worker_seconds": 421},
        {"source_envelope_sha256": "unpublished"},
        {"invoice": 0},
    ):
        with pytest.raises(ValueError):
            check_commissioning_cost(quote | change, campaign, digest)
