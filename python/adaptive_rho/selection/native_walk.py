"""Explicit opt-in v2 export. Historical v1 selector bytes remain unchanged."""
import hashlib
import json
import re

from adaptive_rho.spectral.walk_v2 import WalkSemantics


def executable_native_walk(candidate: dict, *, arithmetic_mode: str, semantics: WalkSemantics,
                           max_steps: int = 100_000, max_restarts: int = 4,
                           reject_inverse_pairs: bool = True, short_cycle_bound: int = 0) -> dict:
    semantics.validate()
    if arithmetic_mode not in ("native_jacobian_v2", "native_edwards_v2"):
        raise ValueError("choose a native mode explicitly; fallback must have its own configuration hash")
    if candidate["r"] != len(semantics.mapping) or len(candidate["steps"]) != candidate["r"]:
        raise ValueError("candidate/semantics r mismatch")
    if max_steps <= 0 or max_restarts < 0 or not 0 <= short_cycle_bound <= 4:
        raise ValueError("invalid bounded restart/short-cycle settings")
    seed = int(candidate["candidate_seed"])
    if not 0 <= seed < 2**64:
        raise ValueError("seed outside uint64")
    # Order and scalar-as-string encoding mirror WalkConfiguration.ComputeHash.
    core = {"schema_version": "2.0.0", "context_id": candidate["context_id"],
            "curve_id": candidate["curve_id"], "subgroup_id": candidate["subgroup_id"],
            "partition": semantics.partition, "arithmetic_mode": arithmetic_mode,
            "root_seed": str(seed), "tag_mapping": list(semantics.mapping),
            "feature_flags": {"assert_invariant": False, "negation_canonicalization": semantics.negation,
                              "non_backtracking": semantics.non_backtracking,
                              "reject_inverse_pairs": reject_inverse_pairs, "short_cycle_bound": short_cycle_bound},
            "restart_policy": {"max_steps_per_restart": max_steps, "max_restarts": max_restarts},
            "steps": [{"alpha": str(int(s["alpha"])), "beta": str(int(s["beta"])),
                       "point": {"x": str(int(s["x"])), "y": str(int(s["y"]))}} for s in candidate["steps"]]}
    # Identifiers are protocol tokens, not arbitrary Unicode (Utf8JsonWriter escaping).
    if any(not isinstance(value, str) or re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,127}", value) is None for value in
           (core["context_id"], core["curve_id"], core["subgroup_id"], candidate["candidate_id"])):
        raise ValueError("configuration identifiers must use safe ASCII protocol tokens")
    digest = hashlib.sha256(json.dumps(core, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()
    return {**core, "candidate_id": candidate["candidate_id"], "r": candidate["r"],
            "configuration_hash": "sha256:" + digest}
