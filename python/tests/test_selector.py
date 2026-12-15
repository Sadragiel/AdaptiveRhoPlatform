from __future__ import annotations

import copy
import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from adaptive_rho.selection import selector
from adaptive_rho.selection.selector import hard_validate, preserve_ties


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def smoke_documents() -> tuple[dict, dict]:
    root = project_root() / "artifacts" / "generated" / "step06-smoke"
    context = json.loads((root / "contexts" / "000000.json").read_text(encoding="utf-8"))
    candidate = json.loads((root / "candidates" / "000000.jsonl").read_text(encoding="utf-8").splitlines()[0])
    return context, candidate


def test_hard_validation_accepts_generated_candidate_and_rejects_corruption() -> None:
    context, candidate = smoke_documents()
    hard_validate(context, candidate, (8, 16, 32, 64))
    corrupted = copy.deepcopy(candidate)
    corrupted["steps"][0]["x"] = str(int(corrupted["steps"][0]["x"]) + 1)
    with pytest.raises(ValueError, match="off curve|reconstruction"):
        hard_validate(context, corrupted, (8, 16, 32, 64))


def test_shortlist_preserves_boundary_ties_deterministically() -> None:
    rows = [{"candidate_id": "c", "score": 0.8}, {"candidate_id": "a", "score": 1.0},
            {"candidate_id": "b", "score": 0.8}, {"candidate_id": "d", "score": 0.1}]
    selected = preserve_ties(rows, "score", 2, 0.0)
    assert [row["candidate_id"] for row in selected] == ["a", "b", "c"]


@pytest.mark.parametrize("failure_level", [0, 1, 2])
@pytest.mark.parametrize("outcome", ["one_failed", "all_failed", "partial_failure", "single_success"])
def test_later_refinement_handles_failed_evaluation(monkeypatch, failure_level, outcome) -> None:
    context, candidate = smoke_documents()
    candidates = [copy.deepcopy(candidate), copy.deepcopy(candidate)]
    candidates[0]["candidate_id"] = "test-a"
    candidates[1]["candidate_id"] = "test-b"
    settings = replace(selector.SelectorSettings.load(
        project_root() / "configs/selection/step09-smoke.json"),
        allowed_r=(candidate["r"],), neural_top_k=2, sample_counts=(32, 64, 128),
        enable_exact_oracle=False, probe_steps=0, probe_repeats=0,
        hand_authored_candidate_ids=("test-a",)).validate()
    calls = []
    from adaptive_rho.spectral import evaluator

    class Session:
        def run(self, names, inputs):
            return [np.array([1.0, 1.0], dtype=np.float32)]

    def evaluate(context, increments, r, plans, tolerance):
        sample_count = len(plans[0].points)
        position = sum(count == sample_count for count in calls)
        calls.append(sample_count)
        target = sample_count == settings.sample_counts[failure_level]
        if target and outcome == "single_success":
            def matrix(context, increments, r, points, tags):
                if points is not plans[0].points:
                    raise ValueError("injected repeat failure")
                return np.full((r, r), 1.0 / r), list(range(r)), []
            monkeypatch.setattr(evaluator, "construct_matrix", matrix)
            return evaluator.sampled_evaluate(context, increments, r, plans, tolerance)
        if target and outcome != "partial_failure" and (outcome == "all_failed" or position == 0):
            return {"status": "numerical_failure", "failures": [{"error": "injected support failure"}]}
        return {"status": "partial_failure" if target and outcome == "partial_failure" else "ok",
                "sampled_spectral_gap_mean": 0.5, "sampled_spectral_gap_ci95_half_width": 0.1,
                "repeat_estimates": [{"normalized_row_entropy": 0.5,
                    "short_return_probability_1": 0.1, "short_return_probability_2": 0.1,
                    "short_return_probability_3": 0.1}],
                "failures": [{"error": "injected partial repeat failure"}]
                    if target and outcome == "partial_failure" else []}

    monkeypatch.setattr(selector, "sampled_evaluate", evaluate)
    if outcome == "all_failed":
        phase = "primary evaluation" if failure_level == 0 else "refinement"
        with pytest.raises(selector.SelectionEvaluationError,
                           match=f"{phase} level {failure_level}.*no usable candidate") as error:
            selector.select_context(context, candidates, Session(), settings)
        assert "test-a" in str(error.value) and "test-b" in str(error.value)
        assert "injected support failure" in str(error.value)
        assert error.value.level == failure_level
        assert len(error.value.diagnostics) == 2
        assert all(len(row["evaluation_history"]) == failure_level + 1
                   for row in error.value.diagnostics)
        assert max(calls) == settings.sample_counts[failure_level]
        return
    trace, selected = selector.select_context(context, candidates, Session(), settings)
    rows = {row["candidate_id"]: row for row in trace["candidates"]}
    for row in rows.values():
        history = row["evaluation_history"]
        expected = failure_level + 1 if outcome == "one_failed" and row["candidate_id"] == "test-a" else 3
        assert [entry["level"] for entry in history] == list(range(expected))
        assert [entry["sample_count"] for entry in history] == list(settings.sample_counts[:expected])
        assert history[-1]["evaluation"] == row["sampled"]
    if outcome == "one_failed":
        assert not rows["test-a"]["finalist"]
        assert rows["test-a"]["refinement_failure"]["level"] == failure_level
        assert rows["test-a"]["refinement_outcome"] == {
            "level": failure_level, "reason": "evaluation_unusable", "status": "numerical_failure"}
        assert rows["test-a"]["sampled"]["status"] == "numerical_failure"
        assert rows["test-b"]["finalist"]
        assert selected["multi_criteria"]["candidate"]["candidate_id"] == "test-b"
        if failure_level == 1:
            assert calls.count(128) == 1  # Failed candidates never re-enter refinement.
    else:
        assert all(row["finalist"] for row in rows.values())
        assert all("refinement_failure" not in row for row in rows.values())
        for row in rows.values():
            partial = row["evaluation_history"][failure_level]["evaluation"]
            assert partial["status"] == "partial_failure"
            assert partial["failures"]
            if outcome == "single_success":
                assert partial["successful_repeats"] == 1
                assert partial["repeat_count"] == 3
                assert partial["sampled_spectral_gap_ci95_half_width"] == 0.0
                if failure_level == 2:
                    assert row["spectral_uncertainty"] == 0.0
            if failure_level < 2:
                assert row["sampled"]["status"] == "ok"


def test_evaluation_history_keeps_independent_snapshots() -> None:
    row = {"candidate_id": "history-test"}
    evaluation = {"status": "partial_failure", "failures": [{"error": "first repeat"}]}
    selector.record_evaluation(row, evaluation, 0, 32)
    evaluation["failures"][0]["error"] = "changed after recording"
    selector.record_evaluation(row, {"status": "numerical_failure", "failures": []}, 1, 64)
    error = selector.SelectionEvaluationError(1, [row])
    row["evaluation_history"][0]["evaluation"]["failures"].clear()
    assert error.diagnostics[0]["evaluation_history"][0]["evaluation"]["failures"] == [
        {"error": "first repeat"}]
    assert [entry["level"] for entry in error.diagnostics[0]["evaluation_history"]] == [0, 1]


@pytest.mark.parametrize("prune_positive_width", [False, True])
def test_mixed_zero_uncertainty_records_pruning_and_final_choice(monkeypatch, prune_positive_width):
    from adaptive_rho.spectral import evaluator

    context, candidate = smoke_documents()
    candidates = [copy.deepcopy(candidate) for _ in range(3)]
    for item, name in zip(candidates, ("zero", "positive", "outside"), strict=True):
        item["candidate_id"] = name
    candidates[1]["steps"].reverse()
    candidates[2]["steps"].reverse()
    zero_increments = evaluator.candidate_increments(candidates[0])
    settings = replace(selector.SelectorSettings.load(
        project_root() / "configs/selection/step09-smoke.json"),
        allowed_r=(candidate["r"],), neural_top_k=2, sample_counts=(32, 64, 128),
        enable_exact_oracle=False, probe_steps=0, probe_repeats=0,
        hand_authored_candidate_ids=("positive",),
        weights={name: float(name == "uncertainty") for name in
                 ("spectral", "entropy", "short_cycle", "arithmetic", "uncertainty", "probe")}).validate()
    calls = {}

    class Session:
        def run(self, names, inputs):
            return [np.array([1.0, 1.0, 0.0], dtype=np.float32)]

    def evaluate(context, increments, r, plans, tolerance):
        count = len(plans[0].points)
        calls[count] = calls.get(count, 0) + 1
        is_zero = increments == zero_increments

        def matrix(context, increments, r, points, tags):
            repeat = next(i for i, plan in enumerate(plans) if points is plan.points)
            if is_zero:
                if repeat:
                    raise ValueError("only one successful repeat for zero-width candidate")
                gap = 0.6
            else:
                center = 0.5 if prune_positive_width else 0.6
                gap = center + (repeat - 1) * 0.02
            return (1 - gap) * np.eye(r) + gap * np.full((r, r), 1 / r), list(range(r)), []

        monkeypatch.setattr(evaluator, "construct_matrix", matrix)
        return evaluator.sampled_evaluate(context, increments, r, plans, tolerance)

    monkeypatch.setattr(selector, "sampled_evaluate", evaluate)
    trace, selected = selector.select_context(context, candidates, Session(), settings)
    rows = {row["candidate_id"]: row for row in trace["candidates"]}
    zero, positive = rows["zero"], rows["positive"]
    assert zero["spectral_uncertainty"] == 0.0
    assert zero["sampled"]["successful_repeats"] == 1
    assert positive["sampled"]["successful_repeats"] == 3
    assert positive["sampled"]["sampled_spectral_gap_ci95_half_width"] > 0
    assert rows["outside"]["refinement_outcome"] == {"level": 0, "reason": "not_neural_shortlisted"}
    assert selected["multi_criteria"]["candidate"]["candidate_id"] == "zero"
    if prune_positive_width:
        decision = positive["refinement_outcome"]
        assert decision["level"] == 1 and decision["reason"] == "interval_pruned"
        assert decision["leader_candidate_id"] == "zero"
        assert decision["candidate_upper"] < decision["leader_lower"]
        assert [entry["level"] for entry in positive["evaluation_history"]] == [0, 1]
        assert calls[128] == 1
    else:
        assert positive["finalist"] and zero["finalist"]
        assert positive["refinement_outcome"] == {"level": 2, "reason": "completed_refinement"}
        assert zero["multi_criteria"]["normalized_uncertainty"] == 0.0
        assert positive["multi_criteria"]["normalized_uncertainty"] == 1.0
        assert zero["multi_criteria"]["multi_criteria_score"] == 0.0
        assert positive["multi_criteria"]["multi_criteria_score"] == -1.0


def test_touching_intervals_keep_candidate_for_next_refinement(monkeypatch):
    context, candidate = smoke_documents()
    candidates = [copy.deepcopy(candidate), copy.deepcopy(candidate)]
    candidates[0]["candidate_id"] = "leader"
    candidates[1]["candidate_id"] = "touching"
    candidates[1]["steps"].reverse()
    touching_increments = selector.candidate_increments(candidates[1])
    settings = replace(selector.SelectorSettings.load(
        project_root() / "configs/selection/step09-smoke.json"),
        allowed_r=(candidate["r"],), neural_top_k=2, sample_counts=(32, 64, 128),
        enable_exact_oracle=False, probe_steps=0, probe_repeats=0,
        hand_authored_candidate_ids=("leader",)).validate()
    touching_sample_counts = []

    class Session:
        def run(self, names, inputs):
            return [np.array([1.0, 1.0], dtype=np.float32)]

    def evaluate(context, increments, r, plans, tolerance):
        touching = increments == touching_increments
        if touching:
            touching_sample_counts.append(len(plans[0].points))
        return {"status": "ok", "sampled_spectral_gap_mean": 0.5 if touching else 0.75,
                "sampled_spectral_gap_ci95_half_width": 0.125,
                "repeat_estimates": [{"normalized_row_entropy": 0.5,
                    "short_return_probability_1": 0.1, "short_return_probability_2": 0.1,
                    "short_return_probability_3": 0.1}], "failures": []}

    monkeypatch.setattr(selector, "sampled_evaluate", evaluate)
    trace, _ = selector.select_context(context, candidates, Session(), settings)
    rows = {row["candidate_id"]: row for row in trace["candidates"]}
    leader = rows["leader"]["evaluation_history"][1]["evaluation"]
    touching = rows["touching"]["evaluation_history"][1]["evaluation"]
    # Binary-exact fractions exercise equality itself, not a numerical near-tie.
    assert (touching["sampled_spectral_gap_mean"] + touching["sampled_spectral_gap_ci95_half_width"]
            == leader["sampled_spectral_gap_mean"] - leader["sampled_spectral_gap_ci95_half_width"])
    assert touching_sample_counts == [32, 64, 128]
    assert rows["touching"]["finalist"]
    assert rows["touching"]["refinement_outcome"] == {"level": 2, "reason": "completed_refinement"}
