import pytest
import numpy as np

from adaptive_rho.spectral.evaluator import CurveContext, multiply, subgroup_states
from adaptive_rho.spectral.walk_v2 import WalkSemantics, canonical, evaluate, transition, require_compatible, VERSION
from adaptive_rho.selection.native_walk import executable_native_walk
from adaptive_rho.spectral.walk_v2 import evaluate_repeated

CONTEXT = CurveContext("native-context", 433, 86, 217, 59, (180, 42))
INCREMENTS = [multiply(CONTEXT.generator, i + 23*(i*i % 59), 433, 86) for i in range(1, 9)]


@pytest.mark.parametrize("negation", [False, True])
@pytest.mark.parametrize("nonbacktracking", [False, True])
def test_exhaustive_accounts_for_memory_and_quotient(negation, nonbacktracking):
    semantics = WalkSemantics(negation=negation, non_backtracking=nonbacktracking)
    result = evaluate(CONTEXT, INCREMENTS, semantics, exact=True)
    assert result["status"] == "ok"
    assert result["transitions"] == (30 if negation else 59) * (8 if nonbacktracking else 1)
    assert np.allclose(np.array(result["matrix"]).sum(axis=1), 1)
    assert result["semantics_hash"] == semantics.digest
    require_compatible(result, semantics)
    with pytest.raises(ValueError, match="mismatch"):
        require_compatible({"evaluator_version": "step07.1"}, semantics)


def test_sampled_reproducibility_support_and_feasibility():
    semantics = WalkSemantics(negation=True, non_backtracking=True)
    a = evaluate(CONTEXT, INCREMENTS, semantics, exact=False, seed=27, sample_count=256)
    assert a == evaluate(CONTEXT, INCREMENTS, semantics, exact=False, seed=27, sample_count=256)
    assert a["status"] == "ok"
    assert evaluate(CONTEXT, INCREMENTS, semantics, exact=True, max_transitions=1)["status"] == "refused_feasibility"
    assert any(evaluate(CONTEXT, INCREMENTS, semantics, exact=False, sample_count=1, seed=s)["status"]
               == "insufficient_row_support" for s in range(8))


def test_inverse_avoidance_matches_kernel_rule():
    increments = [multiply(CONTEXT.generator, i, 433, 86) for i in (1, 58, 2, 57, 3, 56, 4, 55)]
    semantics = WalkSemantics(partition="x_mod_r", non_backtracking=True)
    for point in subgroup_states(CONTEXT):
        for previous in range(8):
            _, selected = transition(CONTEXT, increments, semantics, point, previous)
            assert selected != previous ^ 1


def candidate():
    return {"candidate_id": "native-candidate", "context_id": "native-context", "curve_id": "native-curve",
            "subgroup_id": "native-subgroup", "candidate_seed": 7619, "r": 8,
            "steps": [{"alpha": i, "beta": i*i % 59, "x": p[0], "y": p[1]}
                      for i, p in enumerate(INCREMENTS, 1)]}


def test_export_version_and_semantics_change_hash():
    a = executable_native_walk(candidate(), arithmetic_mode="native_jacobian_v2", semantics=WalkSemantics())
    b = executable_native_walk(candidate(), arithmetic_mode="native_edwards_v2", semantics=WalkSemantics())
    c = executable_native_walk(candidate(), arithmetic_mode="native_jacobian_v2", semantics=WalkSemantics(negation=True))
    assert a["schema_version"] == "2.0.0"
    assert len({a["configuration_hash"], b["configuration_hash"], c["configuration_hash"]}) == 3
    with pytest.raises(ValueError):
        executable_native_walk(candidate(), arithmetic_mode="affine_weierstrass", semantics=WalkSemantics())


def test_configuration_hash_matches_csharp_fixture():
    config = executable_native_walk(candidate(), arithmetic_mode="native_jacobian_v2", semantics=WalkSemantics(),
                                    max_steps=512, max_restarts=12, reject_inverse_pairs=False)
    assert config["configuration_hash"] == "sha256:60eb2950e6de46b9d037ae9cad41e67471692ad65a55472e881e796d7fc3a122"


def test_repeated_uncertainty_is_reproducible_and_failed_support_not_dropped():
    args = dict(seeds=(17, 29, 43), sample_count=256)
    result = evaluate_repeated(CONTEXT, INCREMENTS, WalkSemantics(), **args)
    assert result == evaluate_repeated(CONTEXT, INCREMENTS, WalkSemantics(), **args)
    assert result["status"] == "ok"
    lo, hi = result["aggregate"]["mc_mean_t_interval95"]
    assert lo <= result["aggregate"]["spectral_gap_mean"] <= hi
    missing = evaluate_repeated(CONTEXT, INCREMENTS, WalkSemantics(), seeds=tuple(range(8)), sample_count=1)
    assert missing["status"] == "incomplete_repeats" and missing["aggregate"] is None
    assert len(missing["repeats"]) == 8
    assert evaluate_repeated(CONTEXT, INCREMENTS, WalkSemantics(), max_total_transitions=1, **args)["status"] == "refused_feasibility"
    with pytest.raises(ValueError, match="distinct"):
        evaluate_repeated(CONTEXT, INCREMENTS, WalkSemantics(), seeds=(1, 1), sample_count=32)
