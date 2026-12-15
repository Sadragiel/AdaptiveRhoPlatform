"""Train and export the single Step 08 candidate scorer."""

from __future__ import annotations

import argparse
import copy
from dataclasses import asdict, dataclass
import hashlib
import io
import json
import math
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import time

import numpy as np
import onnxruntime as ort
from scipy.stats import pearsonr, spearmanr
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge
import torch

from .scorer import (CONTEXT_FEATURE_NAMES, STEP_FEATURE_NAMES,
                     DeepSetCandidateScorer, TensorDataset, ranking_loss)
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, file_sha256, sha256
from adaptive_rho.selection_rules import (CURRENT_SELECTION_RULE, finite_number,
                                          validation_selection_key, select_accepted_seed)
from adaptive_rho.numeric_validation import finite_array, parity_error


@dataclass(frozen=True)
class TrainingSettings:
    schema_version: str
    trainer_version: str
    experiment_id: str
    root_seed: int
    candidate_root: str
    label_root: str
    output_root: str
    hidden_size: int
    epochs: int
    patience: int
    learning_rate: float
    weight_decay: float
    ranking_weight: float
    ranking_temperature: float
    seeds: tuple[int, ...]
    top_k: int
    onnx_tolerance: float

    @classmethod
    def load(cls, path: Path) -> "TrainingSettings":
        raw = json.loads(path.read_text(encoding="utf-8"))
        expected = {field.name for field in cls.__dataclass_fields__.values()}
        if set(raw) != expected:
            raise ValueError(f"training config mismatch; unknown={sorted(set(raw)-expected)}, missing={sorted(expected-set(raw))}")
        raw["seeds"] = tuple(raw["seeds"])
        return cls(**raw).validate()

    def validate(self) -> "TrainingSettings":
        for name in ("root_seed", "hidden_size", "epochs", "patience", "top_k"):
            if type(getattr(self, name)) is not int:
                raise ValueError(f"{name} must be an integer")
        if any(type(seed) is not int for seed in self.seeds):
            raise ValueError("training seeds must be integers")
        for name in ("learning_rate", "weight_decay", "ranking_weight", "ranking_temperature", "onnx_tolerance"):
            finite_number(getattr(self, name), name)
        if self.schema_version != "1.0.0" or self.trainer_version != "step08.1":
            raise ValueError("unsupported trainer version")
        if self.hidden_size < 8 or self.epochs < 2 or self.patience < 1 or len(set(self.seeds)) < 3:
            raise ValueError("training configuration is below the accepted multi-seed minimum")
        if not 0 < self.learning_rate < 1 or self.weight_decay < 0 or self.ranking_weight < 0:
            raise ValueError("optimizer configuration is invalid")
        if self.ranking_temperature <= 0:
            raise ValueError("ranking_temperature must be positive")
        if self.top_k < 1 or not 0 < self.onnx_tolerance < 0.01:
            raise ValueError("evaluation configuration is invalid")
        for value in (self.candidate_root, self.label_root, self.output_root):
            path = Path(value)
            if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "artifacts":
                raise ValueError("all dataset/model paths must remain below project artifacts/")
        return self


def checked_manifest(root: Path) -> tuple[dict, str]:
    manifest_path = root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    expected = (root / "manifest.sha256").read_text(encoding="ascii").split()[0]
    actual = file_sha256(manifest_path)
    if expected != actual or not manifest.get("complete"):
        raise ValueError(f"incomplete or hash-mismatched manifest at {root}")
    return manifest, actual


def build_dataset(candidate_root: Path, label_root: Path) -> tuple[TensorDataset, dict]:
    candidate_manifest, candidate_hash = checked_manifest(candidate_root)
    label_manifest, label_hash = checked_manifest(label_root)
    if label_manifest["input_manifest_hash"] != candidate_hash:
        raise ValueError("spectral labels do not belong to the candidate manifest")
    contexts = {}
    candidates = {}
    for entry in candidate_manifest["entries"]:
        context = json.loads((candidate_root / entry["context_path"]).read_text(encoding="utf-8"))
        contexts[context["context_id"]] = context
        for line in (candidate_root / entry["candidate_path"]).read_text(encoding="utf-8").splitlines():
            if line:
                candidate = json.loads(line)
                candidates[candidate["candidate_id"]] = candidate
    labels = {}
    for entry in label_manifest["entries"]:
        for line in (label_root / entry["label_path"]).read_text(encoding="utf-8").splitlines():
            if line:
                label = json.loads(line)
                if label["exact_result"]["status"] == "ok":
                    labels[label["candidate_id"]] = label
    if set(candidates) != set(labels):
        raise ValueError("every training candidate must have one successful exact label")

    count = len(candidates)
    steps = np.zeros((count, 64, len(STEP_FEATURE_NAMES)), dtype=np.float32)
    mask = np.zeros((count, 64), dtype=np.float32)
    global_features = np.zeros((count, len(CONTEXT_FEATURE_NAMES)), dtype=np.float32)
    target = np.zeros(count, dtype=np.float32)
    ids, context_ids, groups, splits = [], [], [], []
    for row, candidate_id in enumerate(sorted(candidates)):
        candidate = candidates[candidate_id]
        label = labels[candidate_id]
        context = contexts[candidate["context_id"]]
        if label["split"] != candidate["split"] or context["split"] != candidate["split"]:
            raise ValueError("split leakage detected during dataset join")
        p, q, r = int(context["modulus"]), int(context["subgroup_order"]), candidate["r"]
        for index, increment in enumerate(candidate["steps"]):
            steps[row, index] = [int(increment["alpha"]) / q, int(increment["beta"]) / q,
                                 int(increment["x"]) / p, int(increment["y"]) / p]
            mask[row, index] = 1.0
        r_one_hot = [float(r == value) for value in (8, 16, 32, 64)]
        global_features[row] = [context["field_bits"] / 20.0, math.ceil(math.log2(q)) / 20.0,
                                *r_one_hot, float(candidate["family"] == "random"),
                                float(context["model_mode"] == "edwards_convertible")]
        target[row] = label["exact_result"]["exact_spectral_gap"]
        ids.append(candidate_id)
        context_ids.append(candidate["context_id"])
        groups.append(candidate["context_id"] + f":r{r}")
        splits.append(candidate["split"])
    dataset = TensorDataset(torch.from_numpy(steps), torch.from_numpy(mask), torch.from_numpy(global_features),
                            torch.from_numpy(target), tuple(ids), tuple(context_ids), tuple(groups), tuple(splits))
    split_contexts = {split: sorted(set(context_id for context_id, value in zip(context_ids, splits, strict=True) if value == split))
                      for split in ("train", "validation", "test")}
    if set(split_contexts["train"]) & set(split_contexts["validation"]) or set(split_contexts["train"]) & set(split_contexts["test"]) or set(split_contexts["validation"]) & set(split_contexts["test"]):
        raise ValueError("context appears in more than one dataset split")
    metadata = {"candidate_manifest_hash": candidate_hash, "label_manifest_hash": label_hash,
                "rows": count, "step_feature_names": STEP_FEATURE_NAMES,
                "context_feature_names": CONTEXT_FEATURE_NAMES,
                "forbidden_features": ["validation_scalar", "exact_*", "sampled_*", "predicted_*"],
                "split_rows": {split: splits.count(split) for split in ("train", "validation", "test")},
                "split_contexts": split_contexts,
                "replication_policy": "test contexts are loaded but not evaluated until model selection is frozen"}
    return dataset, metadata


def dataset_bytes(dataset: TensorDataset, metadata: dict) -> bytes:
    stream = io.BytesIO()
    np.savez_compressed(stream, steps=dataset.steps.numpy(), mask=dataset.mask.numpy(),
                        context=dataset.context.numpy(), target=dataset.target.numpy(),
                        candidate_ids=np.array(dataset.candidate_ids), context_ids=np.array(dataset.context_ids),
                        groups=np.array(dataset.groups), splits=np.array(dataset.splits),
                        metadata=np.array(json.dumps(metadata, sort_keys=True)))
    return stream.getvalue()


def aggregate_features(dataset: TensorDataset) -> np.ndarray:
    result = []
    for steps, mask, context in zip(dataset.steps.numpy(), dataset.mask.numpy(), dataset.context.numpy(), strict=True):
        active = steps[mask > 0]
        result.append(np.concatenate((context, active.mean(0), active.std(0), active.min(0), active.max(0))))
    return np.asarray(result, dtype=np.float64)


def evaluation_metrics(target: np.ndarray, prediction: np.ndarray, groups: tuple[str, ...], top_k: int) -> dict:
    finite_array(target, "evaluation targets")
    finite_array(prediction, "evaluation predictions")
    if target.ndim != 1 or prediction.shape != target.shape or len(groups) != len(target):
        raise ValueError("evaluation arrays and groups must have matching one-dimensional shapes")
    if type(top_k) is not int or top_k < 1:
        raise ValueError("top_k must be a positive integer")
    varying = np.std(prediction) > 0 and np.std(target) > 0
    pearson = pearsonr(target, prediction).statistic if varying else float("nan")
    spearman = spearmanr(target, prediction).statistic if varying else float("nan")
    pair_correct = pair_total = 0
    regrets, uplifts, recoveries = [], [], []
    for group in sorted(set(groups)):
        indices = np.array([i for i, value in enumerate(groups) if value == group])
        actual, predicted = target[indices], prediction[indices]
        for left in range(len(indices)):
            for right in range(left + 1, len(indices)):
                if abs(actual[left] - actual[right]) <= 1e-10:
                    continue
                pair_total += 1
                pair_correct += int(np.sign(actual[left] - actual[right]) == np.sign(predicted[left] - predicted[right]))
        selected = int(np.argmax(predicted))
        regrets.append(float(np.max(actual) - actual[selected]))
        uplifts.append(float(actual[selected] - np.mean(actual)))
        exact_top = set(np.argsort(actual)[-top_k:])
        predicted_top = set(np.argsort(predicted)[-top_k:])
        recoveries.append(len(exact_top & predicted_top) / min(top_k, len(indices)))
    calibration = []
    for bin_indices in np.array_split(np.argsort(prediction), min(10, len(prediction))):
        if len(bin_indices):
            calibration.append(abs(float(np.mean(prediction[bin_indices]) - np.mean(target[bin_indices]))))
    result = {"rows": len(target), "pearson": None if np.isnan(pearson) else float(pearson),
            "spearman": None if np.isnan(spearman) else float(spearman),
            "pair_accuracy": pair_correct / pair_total if pair_total else None,
            "mean_regret": float(np.mean(regrets)), "median_regret": float(np.median(regrets)),
            "mean_uplift_over_random": float(np.mean(uplifts)), "top_k_recovery": float(np.mean(recoveries)),
            "mae": float(np.mean(np.abs(prediction - target))),
            "rmse": float(np.sqrt(np.mean((prediction - target) ** 2))),
            "calibration_error": float(np.mean(calibration))}
    for name, value in result.items():
        if value is not None:
            finite_number(value, f"evaluation {name}")
    return result


def model_predictions(model: DeepSetCandidateScorer, dataset: TensorDataset) -> np.ndarray:
    model.eval()
    with torch.no_grad():
        return model(dataset.steps, dataset.mask, dataset.context).cpu().numpy()


def train_seed(settings: TrainingSettings, seed: int, train: TensorDataset,
               validation: TensorDataset) -> tuple[DeepSetCandidateScorer, dict, list[dict], np.ndarray]:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.use_deterministic_algorithms(True)
    for split in (train, validation):
        for name in ("steps", "mask", "context", "target"):
            finite_array(getattr(split, name).numpy(), f"training {name}")
    active_steps = train.steps[train.mask.bool()]
    step_mean, step_scale = active_steps.mean(0), active_steps.std(0).clamp_min(1e-6)
    context_mean, context_scale = train.context.mean(0), train.context.std(0).clamp_min(1e-6)
    model = DeepSetCandidateScorer(step_mean, step_scale, context_mean, context_scale, settings.hidden_size)
    optimizer = torch.optim.AdamW(model.parameters(), lr=settings.learning_rate, weight_decay=settings.weight_decay)
    best_state, best_key, wait = None, None, 0
    curve = []
    for epoch in range(settings.epochs):
        model.train()
        optimizer.zero_grad()
        prediction = model(train.steps, train.mask, train.context)
        regression = torch.nn.functional.mse_loss(prediction, train.target)
        rank = ranking_loss(prediction, train.target, train.groups, settings.ranking_temperature)
        loss = regression + settings.ranking_weight * rank
        if not torch.isfinite(loss):
            raise ValueError("nonfinite training loss")
        loss.backward()
        if any(p.grad is not None and not torch.isfinite(p.grad).all() for p in model.parameters()):
            raise ValueError("nonfinite training gradient")
        optimizer.step()
        validation_prediction = model_predictions(model, validation)
        metrics = evaluation_metrics(validation.target.numpy(), validation_prediction, validation.groups, settings.top_k)
        key = validation_selection_key(metrics)
        curve.append({"epoch": epoch + 1, "loss": float(loss.detach()), "mse": float(regression.detach()),
                      "ranking_loss": float(rank.detach()), "validation_mean_regret": metrics["mean_regret"],
                      "validation_spearman": metrics["spearman"], "validation_rmse": metrics["rmse"]})
        if best_key is None or key < best_key:
            best_key, wait = key, 0
            best_state = copy.deepcopy(model.state_dict())
        else:
            wait += 1
        if wait >= settings.patience:
            break
    assert best_state is not None
    model.load_state_dict(best_state)
    prediction = model_predictions(model, validation)
    return model, evaluation_metrics(validation.target.numpy(), prediction, validation.groups, settings.top_k), curve, prediction


def baseline_predictions(train: TensorDataset, evaluation: TensorDataset, seed: int) -> dict[str, np.ndarray]:
    x_train, x_eval, y_train = aggregate_features(train), aggregate_features(evaluation), train.target.numpy()
    ridge = Ridge(alpha=1.0).fit(x_train, y_train)
    # sklearn uses a uint32 RandomState seed; protocol/root seeds can be uint64.
    # Preserve all historical uint32 seeds and deterministically fold larger ones.
    tree = RandomForestRegressor(n_estimators=128, max_depth=10, min_samples_leaf=2,
                                 random_state=seed % (2**32), n_jobs=1).fit(x_train, y_train)
    rng = np.random.Generator(np.random.PCG64(seed))
    cheap_rule = x_eval[:, 8 + 4:8 + 8].mean(axis=1) + x_eval[:, 8 + 4 + 4:8 + 4 + 8].mean(axis=1)
    return {"random": rng.random(len(evaluation.target)),
            "mean": np.full(len(evaluation.target), float(y_train.mean())),
            "cheap_rule": cheap_rule, "linear_ridge": ridge.predict(x_eval),
            "random_forest": tree.predict(x_eval)}


def export_onnx(model: DeepSetCandidateScorer, output: Path, fixture: TensorDataset,
                tolerance: float) -> tuple[dict, float]:
    model.eval()
    temporary = output.with_suffix(".tmp.onnx")
    with torch.no_grad():
        torch.onnx.export(model, (fixture.steps, fixture.mask, fixture.context), temporary,
                          input_names=["steps", "mask", "context"], output_names=["score"],
                          dynamic_axes={"steps": {0: "batch"}, "mask": {0: "batch"},
                                        "context": {0: "batch"}, "score": {0: "batch"}},
                          opset_version=18, dynamo=False)
    os.replace(temporary, output)
    expected = model_predictions(model, fixture)
    session = ort.InferenceSession(str(output), providers=["CPUExecutionProvider"])
    actual = session.run(["score"], {"steps": fixture.steps.numpy(), "mask": fixture.mask.numpy(),
                                     "context": fixture.context.numpy()})[0]
    maximum_error = parity_error(expected, actual, tolerance)
    document = {"schema_version": "1.0.0", "model_sha256": file_sha256(output),
                "step_feature_names": STEP_FEATURE_NAMES, "context_feature_names": CONTEXT_FEATURE_NAMES,
                "shape": {"steps": list(fixture.steps.shape), "mask": list(fixture.mask.shape),
                          "context": list(fixture.context.shape), "score": list(expected.shape)},
                "steps": fixture.steps.tolist(), "mask": fixture.mask.tolist(),
                "context": fixture.context.tolist(), "expected_score": expected.tolist(),
                "onnx_score": actual.tolist(), "maximum_absolute_error": maximum_error,
                "tolerance": tolerance}
    return document, maximum_error


def save_checkpoint(path: Path, model: DeepSetCandidateScorer, seed: int, settings: TrainingSettings) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp.pt")
    torch.save({"seed": seed, "settings": asdict(settings), "state_dict": model.state_dict()}, temporary)
    os.replace(temporary, path)


def run(settings: TrainingSettings, project_root: Path) -> dict:
    project_root = project_root.resolve()
    artifacts = (project_root / "artifacts").resolve()
    candidate_root, label_root, output = [(project_root / value).resolve() for value in
                                          (settings.candidate_root, settings.label_root, settings.output_root)]
    if any(artifacts not in path.parents for path in (candidate_root, label_root, output)):
        raise ValueError("artifact path escaped project artifacts root")
    output.mkdir(parents=True, exist_ok=True)
    probe = output / ".checkpoint-write-probe"
    atomic_write(probe, b"ok")
    probe.unlink()
    dataset, dataset_metadata = build_dataset(candidate_root, label_root)
    serialized_dataset = dataset_bytes(dataset, dataset_metadata)
    atomic_write(output / "dataset.npz", serialized_dataset)
    dataset_hash = sha256(serialized_dataset)
    train, validation, replication = dataset.subset("train"), dataset.subset("validation"), dataset.subset("test")
    if set(train.context_ids) & set(replication.context_ids) or set(validation.context_ids) & set(replication.context_ids):
        raise ValueError("replication contexts leaked into development splits")

    started = time.perf_counter()
    seed_results, models, validation_predictions, curves, seed_training_seconds = {}, {}, {}, {}, {}
    for seed in settings.seeds:
        seed_started = time.perf_counter()
        model, metrics, curve, prediction = train_seed(settings, seed, train, validation)
        checkpoint = output / "checkpoints" / f"seed-{seed}.pt"
        save_checkpoint(checkpoint, model, seed, settings)
        seed_results[str(seed)] = {"validation": metrics, "checkpoint_sha256": file_sha256(checkpoint),
                                   "epochs": len(curve)}
        seed_training_seconds[str(seed)] = time.perf_counter() - seed_started
        models[seed], validation_predictions[seed], curves[str(seed)] = model, prediction, curve
    accepted_seed = select_accepted_seed(settings.seeds, seed_results)

    # The replication split is first evaluated only after accepted_seed is frozen above.
    for seed in settings.seeds:
        prediction = model_predictions(models[seed], replication)
        seed_results[str(seed)]["replication"] = evaluation_metrics(
            replication.target.numpy(), prediction, replication.groups, settings.top_k)
    baseline_results = {"validation": {}, "replication": {}}
    for split_name, split in (("validation", validation), ("replication", replication)):
        predictions = baseline_predictions(train, split, settings.root_seed)
        baseline_results[split_name] = {name: evaluation_metrics(split.target.numpy(), values, split.groups, settings.top_k)
                                        for name, values in predictions.items()}

    pairwise = {}
    for left_index, left in enumerate(settings.seeds):
        for right in settings.seeds[left_index + 1:]:
            pairwise[f"{left}:{right}"] = float(spearmanr(validation_predictions[left], validation_predictions[right]).statistic)
    accepted = models[accepted_seed]
    accepted_checkpoint = output / "accepted-model.pt"
    save_checkpoint(accepted_checkpoint, accepted, accepted_seed, settings)
    onnx_path = output / "accepted-model.onnx"
    fixture = validation.subset("validation")
    fixture_indices = torch.arange(min(8, len(fixture.target)))
    fixture = TensorDataset(fixture.steps[fixture_indices], fixture.mask[fixture_indices], fixture.context[fixture_indices],
                            fixture.target[fixture_indices], tuple(fixture.candidate_ids[i] for i in fixture_indices),
                            tuple(fixture.context_ids[i] for i in fixture_indices), tuple(fixture.groups[i] for i in fixture_indices),
                            tuple(fixture.splits[i] for i in fixture_indices))
    parity, maximum_error = export_onnx(accepted, onnx_path, fixture, settings.onnx_tolerance)
    atomic_write(output / "onnx-parity-fixture.json", canonical_bytes(parity, indent=2))

    repeats = 100
    inference_started = time.perf_counter()
    for _ in range(repeats):
        _ = model_predictions(accepted, validation)
    inference_seconds = time.perf_counter() - inference_started
    onnx_session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    validation_inputs = {"steps": validation.steps.numpy(), "mask": validation.mask.numpy(),
                         "context": validation.context.numpy()}
    _ = onnx_session.run(["score"], validation_inputs)
    onnx_batch_started = time.perf_counter()
    for _ in range(repeats):
        _ = onnx_session.run(["score"], validation_inputs)
    onnx_batch_seconds = time.perf_counter() - onnx_batch_started
    single_inputs = {name: value[:1] for name, value in validation_inputs.items()}
    single_repeats = 500
    _ = onnx_session.run(["score"], single_inputs)
    onnx_single_started = time.perf_counter()
    for _ in range(single_repeats):
        _ = onnx_session.run(["score"], single_inputs)
    onnx_single_seconds = time.perf_counter() - onnx_single_started
    metrics = {"schema_version": "1.0.0", "trainer_version": settings.trainer_version,
               "selection_rule_version": CURRENT_SELECTION_RULE,
               "accepted_seed": accepted_seed, "selection_rule": "validation regret, then Spearman, then RMSE",
               "seed_results": seed_results, "multi_seed_validation_spearman": pairwise,
               "baselines": baseline_results, "onnx_maximum_absolute_error": maximum_error,
               "replication_was_untouched_until_selection": True}
    atomic_write(output / "metrics.json", canonical_bytes(metrics, indent=2))
    atomic_write(output / "training-curves.json", canonical_bytes(curves, indent=2))
    atomic_write(output / "dataset-metadata.json", canonical_bytes({**dataset_metadata, "dataset_sha256": dataset_hash}, indent=2))
    runtime = {"schema_version": "1.0.0", "device": "cpu", "cuda_available": torch.cuda.is_available(),
               "total_training_export_seconds": time.perf_counter() - started,
               "validation_batch_rows": len(validation.target), "inference_repeats": repeats,
               "inference_seconds": inference_seconds,
               "seed_training_seconds": seed_training_seconds,
               "pytorch_batch_milliseconds_per_candidate": inference_seconds * 1000 / (repeats * len(validation.target)),
               "onnx_batch_seconds": onnx_batch_seconds,
               "onnx_batch_milliseconds_per_candidate": onnx_batch_seconds * 1000 / (repeats * len(validation.target)),
               "onnx_single_repeats": single_repeats,
               "onnx_single_seconds": onnx_single_seconds,
               "onnx_single_milliseconds_per_candidate": onnx_single_seconds * 1000 / single_repeats}
    atomic_write(output / "runtime.json", canonical_bytes(runtime, indent=2))
    source_paths = [Path(__file__), Path(__file__).with_name("scorer.py"),
                    Path(__file__).parents[1] / "selection_rules.py",
                    Path(__file__).parents[1] / "numeric_validation.py"]
    source_hash = sha256(b"".join(path.read_bytes() for path in sorted(source_paths)))
    dependency_freeze = subprocess.run([sys.executable, "-m", "pip", "freeze"], check=True,
                                       capture_output=True).stdout
    atomic_write(output / "dependencies.txt", dependency_freeze)
    artifacts_manifest = {}
    for name in ("dataset.npz", "accepted-model.pt", "accepted-model.onnx", "onnx-parity-fixture.json",
                 "metrics.json", "training-curves.json", "dataset-metadata.json", "dependencies.txt"):
        path = output / name
        artifacts_manifest[name] = {"sha256": file_sha256(path), "bytes": path.stat().st_size}
    manifest = {"schema_version": "1.0.0", "trainer_version": settings.trainer_version,
                "selection_rule_version": CURRENT_SELECTION_RULE,
                "experiment_id": settings.experiment_id, "config_hash": sha256(canonical_bytes(asdict(settings))),
                "dataset_hash": dataset_hash, "source_hash": source_hash, "accepted_seed": accepted_seed,
                "artifacts": artifacts_manifest,
                "observational_runtime_artifact": "runtime.json"}
    manifest_bytes = canonical_bytes(manifest, indent=2)
    atomic_write(output / "manifest.json", manifest_bytes)
    atomic_write(output / "manifest.sha256", (sha256(manifest_bytes) + "  manifest.json\n").encode())
    return {"manifest_hash": sha256(manifest_bytes), "dataset_hash": dataset_hash,
            "accepted_seed": accepted_seed, "replication_metrics": seed_results[str(accepted_seed)]["replication"],
            "onnx_maximum_absolute_error": maximum_error, **runtime}


def estimate(settings: TrainingSettings, project_root: Path) -> dict:
    candidate_manifest, _ = checked_manifest(project_root / settings.candidate_root)
    rows = candidate_manifest["candidate_rows"]
    return {"rows": rows, "seeds": len(settings.seeds), "maximum_epochs": settings.epochs,
            "estimated_training_seconds_cpu": round(rows * settings.epochs * len(settings.seeds) / 18_000, 1),
            "estimated_checkpoint_bytes": settings.hidden_size * settings.hidden_size * 128,
            "device": "cuda" if torch.cuda.is_available() else "cpu"}


def project_root(start: Path) -> Path:
    for candidate in (start, *start.parents):
        if (candidate / "AdaptiveRhoPlatform.sln").is_file():
            return candidate
    raise FileNotFoundError("AdaptiveRhoPlatform.sln not found")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    parser.add_argument("--estimate-only", action="store_true")
    arguments = parser.parse_args()
    settings = TrainingSettings.load(arguments.config.resolve())
    root = project_root(arguments.config.resolve().parent)
    result = estimate(settings, root) if arguments.estimate_only else run(settings, root)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
