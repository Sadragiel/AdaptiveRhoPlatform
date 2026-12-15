"""Bounded reduced-state diagnostic for the executable v2 walk.

The matrix averages over canonical subgroup points, not the stationary walk
distribution. Even exhaustive enumeration is NOT the full walk Markov matrix.
Previous increment is explicitly part of each reduced state when required.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

import numpy as np

from .evaluator import CurveContext, Point, add, multiply, subgroup_states, tag, matrix_metrics

VERSION = "reduced-walk-v2.1"


@dataclass(frozen=True)
class WalkSemantics:
    partition: str = "tag_mod_r"
    negation: bool = False
    non_backtracking: bool = False
    mapping: tuple[int, ...] = tuple(range(8))

    def validate(self) -> None:
        if self.partition not in ("tag_mod_r", "x_mod_r"):
            raise ValueError("unsupported partition")
        if len(self.mapping) not in (8, 16, 32, 64):
            raise ValueError("unsupported r")
        if any(type(i) is not int or not 0 <= i < len(self.mapping) for i in self.mapping):
            raise ValueError("invalid tag mapping")

    def identity(self) -> dict:
        self.validate()
        return {"evaluator": VERSION, "partition": self.partition,
                "negation_canonicalization": self.negation,
                "non_backtracking": self.non_backtracking, "tag_mapping": list(self.mapping),
                "measure": "uniform_canonical_points_x_previous_increment",
                "interpretation": "reduced_state_diagnostic_not_full_walk_gap"}

    @property
    def digest(self) -> str:
        return "sha256:" + hashlib.sha256(json.dumps(self.identity(), sort_keys=True,
            separators=(",", ":")).encode()).hexdigest()


def canonical(point: Point, p: int, semantics: WalkSemantics) -> Point:
    if point is None or not semantics.negation:
        return point
    return point[0], min(point[1], -point[1] % p)


def point_tag(point: Point, semantics: WalkSemantics) -> int:
    if point is None:
        return 0
    return point[0] % len(semantics.mapping) if semantics.partition == "x_mod_r" else tag(point, len(semantics.mapping))


def transition(context: CurveContext, increments: list[Point], semantics: WalkSemantics,
               point: Point, previous: int | None) -> tuple[Point, int]:
    source = point_tag(point, semantics)
    for offset in range(len(semantics.mapping)):
        index = semantics.mapping[(source + offset) % len(semantics.mapping)]
        if semantics.non_backtracking and previous is not None and add(
                increments[previous], increments[index], context.p, context.a) is None:
            continue
        return canonical(add(point, increments[index], context.p, context.a), context.p, semantics), index
    raise ValueError("non-backtracking has no admissible increment")


def evaluate(context: CurveContext, increments: list[Point], semantics: WalkSemantics, *,
             exact: bool, seed: int = 0, sample_count: int = 4096,
             max_points: int = 100_000, max_transitions: int = 200_000,
             max_matrix_dimension: int = 512) -> dict:
    semantics.validate()
    r = len(semantics.mapping)
    if len(increments) != r or any(i is None for i in increments):
        raise ValueError("invalid increments")
    for point in increments:
        x, y = point
        if not (0 <= x < context.p and 0 <= y < context.p) or (y*y-x*x*x-context.a*x-context.b) % context.p or multiply(point, context.q, context.p, context.a) is not None:
            raise ValueError("increment outside subgroup")
    previous_values = range(r) if semantics.non_backtracking else (None,)
    observations = context.q if exact else sample_count
    if observations <= 0 or observations > max_points or observations * len(previous_values) > max_transitions:
        return {"status": "refused_feasibility", "semantics": semantics.identity()}
    if r * len(previous_values) > max_matrix_dimension:
        return {"status": "refused_feasibility", "semantics": semantics.identity()}
    if exact:
        # Unique quotient points: identity is not overweighted by enumerating +/-.
        points = sorted(set(canonical(p, context.p, semantics) for p in subgroup_states(context)),
                        key=lambda p: (-1, -1) if p is None else p)
    else:
        if context.q > np.iinfo(np.int64).max:
            return {"status": "refused_feasibility", "reason": "sample scalar int64 bound"}
        rng = np.random.Generator(np.random.PCG64(seed))
        # Keep one representative per +/- pair (and identity once).
        points = []
        while len(points) < sample_count:
            scalar = int(rng.integers(context.q))
            point = multiply(context.generator, scalar, context.p, context.a)
            representative = canonical(point, context.p, semantics)
            if point != representative:
                continue
            points.append(representative)
    edges = []
    for point in points:
        for previous in previous_values:
            next_point, index = transition(context, increments, semantics, point, previous)
            source = (point_tag(point, semantics), previous if semantics.non_backtracking else -1)
            dest = (point_tag(next_point, semantics), index if semantics.non_backtracking else -1)
            edges.append((source, dest))
    states = sorted(set(s for edge in edges for s in edge))
    indexes = {s: i for i, s in enumerate(states)}
    counts = np.zeros((len(states), len(states)))
    for source, dest in edges:
        counts[indexes[source], indexes[dest]] += 1
    support = counts.sum(axis=1)
    result = {"evaluator_version": VERSION, "semantics": semantics.identity(),
              "semantics_hash": semantics.digest, "enumeration": "exhaustive" if exact else "sampled",
              "seed": None if exact else seed, "transitions": len(edges),
              "states": states, "row_support": support.astype(int).tolist(),
              "uncertainty": "none_enumeration" if exact else "single_repeat_no_confidence_interval"}
    if np.any(support == 0):
        return {**result, "status": "insufficient_row_support"}
    matrix = counts / support[:, None]
    return {**result, "status": "ok", "matrix": matrix.tolist(),
            "metrics": matrix_metrics(matrix, support)}


def require_compatible(manifest: dict, semantics: WalkSemantics) -> None:
    if manifest.get("evaluator_version") != VERSION or manifest.get("semantics_hash") != semantics.digest:
        raise ValueError("dataset/model/walk semantics mismatch; retraining or matching labels required")


def evaluate_repeated(context: CurveContext, increments: list[Point], semantics: WalkSemantics, *,
                      seeds: tuple[int, ...], sample_count: int,
                      max_total_transitions: int = 200_000) -> dict:
    """Independent Monte Carlo repeats; uncertainty concerns this reduced proxy only.

    Failed-support repeats are retained and make the aggregate unusable. Never
    average only the convenient repeats or mistake replicate spread for mixing.
    """
    semantics.validate()
    if not 2 <= len(seeds) <= 32 or len(set(seeds)) != len(seeds) or any(
            type(s) is not int or not 0 <= s < 2**64 for s in seeds):
        raise ValueError("two to 32 distinct uint64 seeds required")
    if type(sample_count) is not int or sample_count <= 0:
        raise ValueError("positive integer sample count required")
    transitions = sample_count * len(seeds) * (len(semantics.mapping) if semantics.non_backtracking else 1)
    if transitions > max_total_transitions:
        return {"status": "refused_feasibility", "evaluator_version": VERSION,
                "semantics_hash": semantics.digest, "requested_transitions": transitions}
    repeats = [evaluate(context, increments, semantics, exact=False, seed=s, sample_count=sample_count)
               for s in seeds]
    result = {"evaluator_version": VERSION, "semantics": semantics.identity(),
              "semantics_hash": semantics.digest, "seeds": list(seeds), "repeats": repeats,
              "sample_count_per_repeat": sample_count,
              "uncertainty_scope": "Monte Carlo error of reduced diagnostic, not full-walk mixing or model accuracy"}
    if any(r["status"] != "ok" for r in repeats):
        return {**result, "status": "incomplete_repeats", "aggregate": None}
    from scipy.stats import t
    gaps = np.array([r["metrics"]["spectral_gap"] for r in repeats])
    mean = float(gaps.mean())
    std = float(gaps.std(ddof=1))
    half = float(t.ppf(.975, len(seeds)-1) * std / np.sqrt(len(seeds)))
    return {**result, "status": "ok", "aggregate": {"spectral_gap_mean": mean,
            "spectral_gap_std": std, "mc_mean_t_interval95": [mean-half, mean+half],
            "interval_assumption": "approximate independent replicate means; small-repeat intervals exploratory"}}
