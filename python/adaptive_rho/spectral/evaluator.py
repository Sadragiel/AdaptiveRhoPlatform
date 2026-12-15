"""Versioned reduced tag-transition evaluators; never a full point-state matrix."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import math
from typing import Iterable

import numpy as np
from scipy.linalg import eigvals

Point = tuple[int, int] | None


def inverse(value: int, modulus: int) -> int:
    return pow(value, -1, modulus)


def add(left: Point, right: Point, p: int, a: int) -> Point:
    if left is None:
        return right
    if right is None:
        return left
    x1, y1 = left
    x2, y2 = right
    if x1 == x2 and (y1 + y2) % p == 0:
        return None
    if left == right:
        if y1 % p == 0:
            return None
        slope = (3 * x1 * x1 + a) * inverse(2 * y1 % p, p) % p
    else:
        slope = (y2 - y1) * inverse((x2 - x1) % p, p) % p
    x3 = (slope * slope - x1 - x2) % p
    return x3, (slope * (x1 - x3) - y1) % p


def multiply(point: Point, scalar: int, p: int, a: int) -> Point:
    result: Point = None
    addend = point
    while scalar:
        if scalar & 1:
            result = add(result, addend, p, a)
        addend = add(addend, addend, p, a)
        scalar >>= 1
    return result


def tag(point: Point, r: int) -> int:
    if point is None:
        return 0
    x, y = point
    xb = x.to_bytes(max(1, (x.bit_length() + 7) // 8), "big")
    yb = y.to_bytes(max(1, (y.bit_length() + 7) // 8), "big")
    encoded = len(xb).to_bytes(4, "big") + xb + len(yb).to_bytes(4, "big") + yb
    return int.from_bytes(hashlib.sha256(encoded).digest()[:8], "big") % r


@dataclass(frozen=True)
class CurveContext:
    context_id: str
    p: int
    a: int
    b: int
    q: int
    generator: Point

    @classmethod
    def from_document(cls, document: dict) -> "CurveContext":
        generator = document["generator"]
        return cls(document["context_id"], int(document["modulus"]), int(document["a"]),
                   int(document["b"]), int(document["subgroup_order"]),
                   (int(generator["x"]), int(generator["y"])))


@dataclass(frozen=True)
class SharedSample:
    seed: int
    scalars: np.ndarray
    points: tuple[Point, ...]
    source_tags: np.ndarray


def subgroup_states(context: CurveContext) -> tuple[Point, ...]:
    states: list[Point] = [None]
    current: Point = None
    for _ in range(1, context.q):
        current = add(current, context.generator, context.p, context.a)
        states.append(current)
    if add(current, context.generator, context.p, context.a) is not None:
        raise ValueError("generator order does not match subgroup order")
    return tuple(states)


def shared_sample(context: CurveContext, r: int, sample_count: int, seed: int) -> SharedSample:
    rng = np.random.Generator(np.random.PCG64(seed))
    scalars = rng.integers(0, context.q, size=sample_count, dtype=np.int64)
    points = tuple(multiply(context.generator, int(s), context.p, context.a) for s in scalars)
    tags = np.fromiter((tag(point, r) for point in points), dtype=np.int64, count=sample_count)
    return SharedSample(seed, scalars, points, tags)


def transition_matrix(points: Iterable[Point], source_tags: np.ndarray, increments: list[Point],
                      r: int, p: int, a: int) -> tuple[np.ndarray, list[int], list[int]]:
    points_tuple = tuple(points)
    active = sorted(set(int(value) for value in source_tags))
    active_set = set(active)
    destination_tags = [tag(add(point, increments[int(source)], p, a), r)
                        for point, source in zip(points_tuple, source_tags, strict=True)]
    active = sorted(active_set | set(destination_tags))
    index = {original: reduced for reduced, original in enumerate(active)}
    counts = np.zeros((len(active), len(active)), dtype=np.float64)
    sources = np.zeros(len(active), dtype=np.int64)
    for source, destination in zip(source_tags, destination_tags, strict=True):
        i, j = index[int(source)], index[destination]
        counts[i, j] += 1.0
        sources[i] += 1
    empty = [active[i] for i, count in enumerate(sources) if count == 0]
    if empty:
        raise ValueError(f"sampled destination tags lack source observations: {empty}")
    matrix = counts / sources[:, None]
    return matrix, active, [value for value in range(r) if value not in active_set]


def construct_matrix(context: CurveContext, increments: list[Point], r: int,
                     points: tuple[Point, ...], source_tags: np.ndarray) -> tuple[np.ndarray, list[int], list[int]]:
    return transition_matrix(points, source_tags, increments, r, context.p, context.a)


def matrix_metrics(matrix: np.ndarray, source_counts: np.ndarray | None = None,
                   tolerance: float = 1e-10) -> dict:
    if matrix.ndim != 2 or matrix.shape[0] != matrix.shape[1] or matrix.shape[0] == 0:
        raise ValueError("transition matrix must be nonempty and square")
    if not np.all(np.isfinite(matrix)) or float(matrix.min()) < -tolerance:
        raise ValueError("transition matrix contains invalid probabilities")
    row_sums = matrix.sum(axis=1)
    max_row_error = float(np.max(np.abs(row_sums - 1.0)))
    if max_row_error > tolerance:
        raise ValueError(f"row-stochastic tolerance exceeded: {max_row_error}")
    values = eigvals(matrix)
    magnitudes = np.sort(np.abs(values))[::-1]
    leading_error = abs(float(magnitudes[0]) - 1.0)
    if leading_error > 1e-8:
        raise ValueError(f"leading eigenvalue is not one: {magnitudes[0]}")
    second = float(magnitudes[1]) if len(magnitudes) > 1 else 0.0
    gap = max(0.0, min(1.0, 1.0 - second))
    positive = np.where(matrix > 0.0, matrix, 1.0)
    entropy_rows = -np.sum(np.where(matrix > 0.0, matrix * np.log(positive), 0.0), axis=1)
    entropy = float(np.mean(entropy_rows / math.log(matrix.shape[0]))) if matrix.shape[0] > 1 else 0.0
    if source_counts is None:
        source_distribution = np.full(matrix.shape[0], 1.0 / matrix.shape[0])
    else:
        source_distribution = source_counts / source_counts.sum()
    imbalance = float(np.max(np.abs(source_distribution - 1.0 / matrix.shape[0])))
    powers = [matrix, matrix @ matrix, matrix @ matrix @ matrix]
    returns = [float(np.mean(np.diag(power))) for power in powers]
    return {
        "spectral_gap": gap,
        "leading_eigenvalue_magnitudes": [float(value) for value in magnitudes[:5]],
        "max_row_sum_error": max_row_error,
        "row_imbalance": imbalance,
        "normalized_row_entropy": entropy,
        "short_return_probability_1": returns[0],
        "short_return_probability_2": returns[1],
        "short_return_probability_3": returns[2],
        "matrix_dimension": int(matrix.shape[0]),
    }


def exact_evaluate(context: CurveContext, increments: list[Point], r: int,
                   exact_limit: int, tolerance: float,
                   cached_points: tuple[Point, ...] | None = None,
                   cached_tags: np.ndarray | None = None) -> dict:
    if context.q > exact_limit:
        return {"status": "refused_feasibility", "subgroup_order": context.q,
                "exact_max_subgroup_order": exact_limit}
    if r > 64:
        return {"status": "refused_feasibility", "reason": "matrix dimension exceeds 64"}
    try:
        points = cached_points if cached_points is not None else subgroup_states(context)
        tags = cached_tags if cached_tags is not None else np.fromiter(
            (tag(point, r) for point in points), dtype=np.int64, count=context.q)
        matrix, active, empty = construct_matrix(context, increments, r, points, tags)
        counts = np.array([np.count_nonzero(tags == value) for value in active], dtype=np.float64)
        metrics = matrix_metrics(matrix, counts, tolerance)
        return {"status": "ok", "enumerated_states": context.q, "active_tags": active,
                "empty_tags": empty, **{"exact_" + key: value for key, value in metrics.items()}}
    except Exception as error:  # failure is data, never a dropped row
        return {"status": "numerical_failure", "error_type": type(error).__name__, "error": str(error)}


def sampled_evaluate(context: CurveContext, increments: list[Point], r: int,
                     plans: list[SharedSample], tolerance: float) -> dict:
    estimates: list[dict] = []
    failures: list[dict] = []
    for repeat, plan in enumerate(plans):
        try:
            matrix, active, empty = construct_matrix(context, increments, r, plan.points, plan.source_tags)
            counts = np.array([np.count_nonzero(plan.source_tags == value) for value in active], dtype=np.float64)
            estimates.append({"repeat": repeat, "seed": str(plan.seed), "active_tags": active,
                              "empty_tags": empty, **matrix_metrics(matrix, counts, tolerance)})
        except Exception as error:
            failures.append({"repeat": repeat, "seed": str(plan.seed), "error_type": type(error).__name__, "error": str(error)})
    if not estimates:
        return {"status": "numerical_failure", "sample_count": len(plans[0].points), "failures": failures}
    gaps = np.array([item["spectral_gap"] for item in estimates])
    std = float(np.std(gaps, ddof=1)) if len(gaps) > 1 else 0.0
    return {"status": "ok" if not failures else "partial_failure", "sample_count": len(plans[0].points),
            "repeat_count": len(plans), "successful_repeats": len(estimates),
            "sampled_spectral_gap_mean": float(np.mean(gaps)), "sampled_spectral_gap_std": std,
            "sampled_spectral_gap_ci95_half_width": 1.96 * std / math.sqrt(len(gaps)),
            "repeat_estimates": estimates, "failures": failures}


def candidate_increments(document: dict) -> list[Point]:
    return [(int(step["x"]), int(step["y"])) for step in document["steps"]]
