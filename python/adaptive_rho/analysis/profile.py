"""Pilot profile validation: separate from, and cannot relax, the tiny-smoke envelope."""
from __future__ import annotations

import hashlib
import json

METHODS = ("random_static", "spectral_static", "neural_static", "refined_static", "refined_adaptive")


def validate_profile(raw: dict) -> dict:
    expected = {"schema_version", "data_role", "root_seed", "context_count", "minimum_field_bits",
                "maximum_field_bits", "minimum_subgroup_bits", "maximum_subgroup_bits", "r_values", "pool_size_per_context_per_r", "train_seeds", "epochs",
                "solver_seeds", "methods", "unit_deadline_seconds", "maximum_task_starts",
                "maximum_concurrent_workers", "maximum_artifact_bytes", "arithmetic_max_bits",
                "negation_canonicalization", "non_backtracking", "floyd_enabled"}
    if set(raw) != expected or raw["schema_version"] != "pilot-profile.1" or raw["data_role"] not in ("pilot_holdout", "calibration"):
        raise ValueError("unknown/incomplete pilot profile")
    integers = ("root_seed", "context_count", "minimum_field_bits", "maximum_field_bits", "pool_size_per_context_per_r",
                "epochs", "unit_deadline_seconds", "maximum_task_starts", "maximum_concurrent_workers",
                "maximum_artifact_bytes", "arithmetic_max_bits", "minimum_subgroup_bits", "maximum_subgroup_bits")
    if any(type(raw[k]) is not int for k in integers):
        raise ValueError("integer protocol values required")
    if not 0 <= raw["root_seed"] < 2**63 or raw["context_count"] not in (20, 40, 60, 80):
        raise ValueError("bounded stratified context blocks required")
    if not 9 <= raw["minimum_field_bits"] <= raw["maximum_field_bits"] <= 13 or raw["arithmetic_max_bits"] != 255:
        raise ValueError("research field range differs from arithmetic bit ceiling")
    if not 5 <= raw["minimum_subgroup_bits"] <= raw["maximum_subgroup_bits"] <= 13 or raw["minimum_subgroup_bits"] > raw["maximum_field_bits"]:
        raise ValueError("invalid research subgroup range")
    if raw["r_values"] not in ([8], [8, 16]) or not 4 <= raw["pool_size_per_context_per_r"] <= 16:
        raise ValueError("candidate pool bounds exceeded")
    for k, maximum in (("train_seeds", 3), ("solver_seeds", 3)):
        values = raw[k]
        if not isinstance(values, list) or not 1 <= len(values) <= maximum or len(set(values)) != len(values) or any(type(v) is not int or not 0 <= v < 2**31 for v in values):
            raise ValueError("invalid frozen seeds")
    if len(raw["train_seeds"]) != 3:
        raise ValueError("existing trainer requires three declared seeds")
    if not 2 <= raw["epochs"] <= 40 or tuple(raw["methods"]) != METHODS:
        raise ValueError("pilot must retain the declared five controls")
    if raw["maximum_concurrent_workers"] != 2 or not 10 <= raw["unit_deadline_seconds"] <= 180:
        raise ValueError("worker/deadline bounds exceeded")
    if not 1 <= raw["maximum_task_starts"] <= 512 or not 1 <= raw["maximum_artifact_bytes"] <= 128*1024*1024:
        raise ValueError("start/storage bounds exceeded")
    if any(raw[k] is not False for k in ("negation_canonicalization", "non_backtracking", "floyd_enabled")):
        raise ValueError("primary pilot freezes baseline walk semantics; optimization ablations require separate identity")
    # Two logical DP partitions are executed inside each solver unit. They are
    # not one Fargate task each: the production campaign ledger intentionally
    # shards the immutable unit list across two bounded execution tasks.
    units = raw["context_count"] // 5 * len(raw["solver_seeds"]) * len(raw["r_values"]) * len(METHODS)
    if units < 1:
        raise ValueError("empty solver campaign")
    # The cloud holdout campaign is deliberately compiled into seven Fargate
    # starts (five upstream/reduction stages plus two execution shards) and one
    # retry slot.  A local calibration profile uses the same scientific schema
    # but may enumerate more in-process units; its counter is not AWS launch
    # authority and must not be confused with the eight-start cloud envelope.
    if raw["data_role"] == "pilot_holdout":
        upstream_and_reduction = 4 + len(raw["r_values"])
        planned_task_starts = upstream_and_reduction + raw["maximum_concurrent_workers"]
        if planned_task_starts > raw["maximum_task_starts"] or raw["maximum_task_starts"] != 8:
            raise ValueError("start envelope cannot cover comparisons, ablations and upstream stages")
    return raw


def profile_hash(raw: dict) -> str:
    validate_profile(raw)
    return "sha256:" + hashlib.sha256(json.dumps(raw, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def series_plan(raw: dict, contexts: list[dict]) -> list[dict]:
    validate_profile(raw)
    if len(contexts) != raw["context_count"] or len({c["context_id"] for c in contexts}) != len(contexts):
        raise ValueError("context inventory mismatch")
    expected = {"train": raw["context_count"] * 3 // 5, "validation": raw["context_count"] // 5,
                "test": raw["context_count"] // 5}
    if {s: sum(c["split"] == s for c in contexts) for s in expected} != expected:
        raise ValueError("grouped split does not match pilot-contexts.1")
    result = []
    for context in sorted(contexts, key=lambda c: c["context_id"]):
        if context["split"] != "test":
            continue
        for r in raw["r_values"]:
            for seed in raw["solver_seeds"]:
                for method in METHODS:
                    key = f'{context["context_id"]}:r{r}:s{seed}:{method}'
                    result.append({"unit_id": "pilot-" + hashlib.sha256(key.encode()).hexdigest()[:24],
                        "context_id": context["context_id"], "r": r, "paired_seed": seed, "method": method,
                        "arithmetic_mode": "native_edwards_v2" if context["model_mode"] == "edwards_convertible" else "native_jacobian_v2",
                        "profile_hash": profile_hash(raw), "data_role": raw["data_role"]})
    # Frozen pseudorandom execution order avoids always giving one method the
    # cold-start position. Pairing is by identity, never by execution adjacency.
    return sorted(result, key=lambda u: hashlib.sha256(f'{raw["root_seed"]}:{u["unit_id"]}:order-v1'.encode()).digest())
