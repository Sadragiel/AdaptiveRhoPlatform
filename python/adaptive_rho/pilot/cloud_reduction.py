"""Build the bounded pilot report from the accepted two-shard aggregate.

This worker has no AWS SDK, accounting, launch, retry, or acceptance authority.
Its cost input is a frozen reservation estimate and is never reported as billing.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil

from adaptive_rho.analysis.profile import profile_hash, validate_profile
from adaptive_rho.pilot.reduction import build as reduce_pilot
from adaptive_rho.pilot.cost_contract import check_commissioning_cost
from adaptive_rho.spectral.pipeline import file_sha256


def build(workspace: Path, configuration: dict) -> dict:
    workspace = workspace.resolve(strict=True)
    if (type(configuration) is not dict or set(configuration) !=
            {"schema_version", "capsule", "cost_estimate"} or
            configuration["schema_version"] != "pilot-reduction-dispatch.1"):
        raise ValueError("invalid pilot reduction dispatch")
    capsule, cost = configuration["capsule"], configuration["cost_estimate"]
    if (type(capsule) is not dict or capsule.get("schema_version") != "pilot-cloud-capsule.1" or
            type(cost) is not dict or cost.get("schema_version") not in ("pilot-cost-estimate.1", "pilot-cost-estimate.2") or
            type(cost.get("pilot_reservation_micro_usd")) is not int or
            not 0 <= cost["pilot_reservation_micro_usd"] <= 1_000_000 or
            cost.get("billing_verified") is not False):
        raise ValueError("invalid frozen pilot reduction inputs")
    if cost["schema_version"] == "pilot-cost-estimate.2":
        check_commissioning_cost(cost, capsule["experiment_id"], capsule["profile_hash"])
    profile = capsule.get("profile")
    validate_profile(profile)
    if profile_hash(profile) != capsule.get("profile_hash"):
        raise ValueError("pilot reduction profile mismatch")
    reduction = capsule.get("compiled_settings", {}).get("reduction", {})
    if (reduction.get("schema_version") != "pilot-reduction-settings.1" or
            reduction.get("experiment_id") != capsule.get("experiment_id") or
            reduction.get("profile_hash") != capsule.get("profile_hash") or
            reduction.get("expected_shards") != 2):
        raise ValueError("pilot reduction settings mismatch")

    execution = workspace / "artifacts" / "execution"
    # Unit settings deliberately retain their worker-local immutable paths.
    # Recreate that namespace from shard zero after the aggregate validator has
    # proved both shards carry identical plans. Never modify signed settings.
    prepared = workspace / "artifacts" / "pilot-execution"
    if prepared.exists():
        raise ValueError("fresh cloud reduction materialization required")
    primary, ablations = prepared / "primary", prepared / "ablations"
    shutil.copytree(execution / "prepared" / "primary", primary)
    shutil.copytree(execution / "prepared" / "ablations", ablations)
    shards = [execution / "results" / f"pilot-shard-{i}-results.json" for i in range(2)]
    output = workspace / "artifacts" / "reduction"
    manifest = reduce_pilot(workspace, primary, ablations, shards, output, cost)
    return {"schema_version": "pilot-cloud-reduction.1", "experiment_id": capsule["experiment_id"],
            "profile_hash": capsule["profile_hash"], "report_sha256": file_sha256(output / "report.json"),
            "manifest_sha256": file_sha256(output / "manifest.json"), "manifest": manifest}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--configuration", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.workspace, json.loads(args.configuration.read_text())), sort_keys=True))


if __name__ == "__main__":
    main()
