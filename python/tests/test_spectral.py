import numpy as np

from adaptive_rho.spectral.evaluator import (
    CurveContext,
    exact_evaluate,
    matrix_metrics,
    multiply,
    shared_sample,
)
from adaptive_rho.spectral.pipeline import SpectralSettings


def test_known_mixing_matrix_metrics() -> None:
    metrics = matrix_metrics(np.array([[0.5, 0.5], [0.5, 0.5]]))
    assert abs(metrics["spectral_gap"] - 1.0) < 1e-12
    assert abs(metrics["normalized_row_entropy"] - 1.0) < 1e-12
    assert abs(metrics["short_return_probability_1"] - 0.5) < 1e-12
    assert metrics["max_row_sum_error"] == 0.0


def test_exact_result_is_reproducible_and_feasibility_is_explicit() -> None:
    context = CurveContext("fixture-107", 101, 3, 17, 107, (0, 44))
    increments = [multiply(context.generator, scalar, context.p, context.a) for scalar in range(1, 9)]
    first = exact_evaluate(context, increments, 8, 200, 1e-10)
    second = exact_evaluate(context, increments, 8, 200, 1e-10)
    assert first == second
    assert first["status"] == "ok"
    refused = exact_evaluate(context, increments, 8, 100, 1e-10)
    assert refused["status"] == "refused_feasibility"
    assert "exact_spectral_gap" not in refused


def test_shared_sampling_is_deterministic() -> None:
    context = CurveContext("fixture-107", 101, 3, 17, 107, (0, 44))
    first = shared_sample(context, 8, 128, 12345)
    second = shared_sample(context, 8, 128, 12345)
    assert np.array_equal(first.scalars, second.scalars)
    assert first.points == second.points
    assert np.array_equal(first.source_tags, second.source_tags)


def test_paths_cannot_escape_artifacts() -> None:
    settings = SpectralSettings("1.0.0", "step07.1", "test", 1,
                                "../source", "artifacts/out", 100,
                                (32, 64), 2, 0.1, 1, 1e-10,
                                "sha256_point_mod_r", "identity")
    try:
        settings.validate()
    except ValueError as error:
        assert "artifacts" in str(error)
    else:
        raise AssertionError("escaping input path was accepted")
