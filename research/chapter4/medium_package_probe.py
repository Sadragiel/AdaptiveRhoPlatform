"""Offline feasibility probe for one frozen 64-task load in all six configurations."""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import json
import math
from pathlib import Path
import random
import resource
import sys
import time

import onnxruntime as ort
import chapter4_local_workload as workload
from adaptive_rho.spectral.pipeline import canonical_bytes, derive_seed

CONFIGS = workload.CONFIGS
PHASE_WIDTHS = (16, 32, 16)
MODEL_HASH = "70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65"


def load_model(model_path: str) -> None:
    model = Path(model_path)
    if sha256(model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Frozen model SHA-256 mismatch")
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    workload.MODEL = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def bounded_dp(context, target, advance, rng, modified, maximum, cutoff):
    """Continue starting short walks while the declared global work budget permits."""
    store, pending = {}, []
    steps = hits = walk = 0

    def flush():
        for walk_id, state in pending:
            previous = store.get(state[0])
            if previous is None:
                if len(store) >= 32768:
                    return None, True
                store[state[0]] = (walk_id, state)
            elif previous[0] != walk_id:
                answer = workload.resolve(previous[1], state, context.q)
                if answer is not None:
                    return answer, False
        pending.clear()
        return None, False

    while steps < maximum:
        walk += 1
        state = workload.make_start(context, target, rng)
        if modified:
            state = workload.canonicalize(state, context.p, context.q)
        for _ in range(min(4096, maximum - steps)):
            if time.perf_counter_ns() >= cutoff:
                return "timeout", None, steps, hits
            state = advance(state)
            steps += 1
            if workload.dp(state[0], 8):
                hits += 1
                pending.append((walk, state))
                if len(pending) == workload.DP_BATCH:
                    answer, full = flush()
                    if answer is not None:
                        return "solved", answer, steps, hits
                    if full:
                        return "work_limit", None, steps, hits
                break
    answer, _ = flush()
    return ("solved" if answer is not None else "work_limit"), answer, steps, hits


def task(doc, variant, seed, cutoff, maximum_transitions):
    start = time.perf_counter_ns()
    context, target = workload.context(doc)
    if context.q.bit_length() not in range(36, 41) or context.p != 4 * context.q - 1:
        raise ValueError("Non-medium context")
    result = {"context_id": context.context_id, "status": "timeout", "answer": None,
              "transitions": 0, "dp_hits": 0, "candidate": None, "policy_sha256": None,
              "selection_ns": 0, "search_ns": 0}
    if start >= cutoff:
        return result
    # The independent target-range ONNX replay qualified this frozen model for
    # finite screening scores. Selection and the mathematical witness are checked separately.
    table, ordinal, trace = workload.build_selection(context, target, doc, variant, medium=False)
    selected = time.perf_counter_ns()
    result["selection_ns"] = selected - start
    if table is None:
        result["status"] = "selection_failed"
        return result
    result.update(candidate=ordinal, policy_sha256=workload.digest((trace, table)))
    if selected >= cutoff:
        return result
    level = CONFIGS.index(variant)
    use_dp = level >= 3
    maximum = 8 * math.isqrt(context.q)
    if maximum_transitions:
        maximum = min(maximum, maximum_transitions)
    rng = random.Random(derive_seed(workload.ROOT, context.context_id, seed, "paired-search"))
    advance = workload.walk_advance(context, table, level >= 2)
    if use_dp:
        status, answer, steps, hits = bounded_dp(context, target, advance, rng, level >= 2, maximum, cutoff)
    else:
        starts = [workload.make_start(context, target, rng) for _ in range(workload.RESTARTS)]
        if level >= 2:
            starts = [workload.canonicalize(state, context.p, context.q) for state in starts]
        per_start = maximum // workload.RESTARTS
        steps = hits = 0
        for state in starts:
            status, answer, used, _ = workload.floyd(state, advance, context.q, per_start, cutoff)
            steps += used
            if status in ("solved", "timeout"):
                break
    if answer is not None:
        workload.checked_answer(context, target, answer)
    if steps > maximum:
        raise RuntimeError("Probe exceeded its declared transition budget")
    return result | {"status": status, "answer": answer, "transitions": steps,
                     "dp_hits": hits, "search_ns": time.perf_counter_ns() - selected}


def valid_shard(documents, variant, seed, cutoff, maximum):
    started = time.perf_counter_ns()
    outputs = [task(doc, variant, seed, cutoff, maximum) for doc in documents]
    return {"worker_elapsed_ns": time.perf_counter_ns() - started,
            "worker_peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024,
            "tasks": outputs}


def run_package(documents, configuration, seed, seconds, maximum, model):
    workers_per_phase = (1, 2, 1) if configuration in ("adaptive_dp", "full") else (2, 2, 2)
    started = time.perf_counter_ns()
    cutoff = started + seconds * 10**9
    offset, phases = 0, []
    with ProcessPoolExecutor(2, initializer=load_model, initargs=(str(model),)) as executor:
        for width, workers in zip(PHASE_WIDTHS, workers_per_phase, strict=True):
            next_phase = offset + width
            work = [documents[offset + lane:next_phase:workers] for lane in range(workers)]
            then = time.perf_counter_ns()
            jobs = [executor.submit(valid_shard, units, configuration, seed, cutoff, maximum) for units in work]
            shards = [job.result(timeout=max(30, seconds + 10)) for job in jobs]
            phases.append({"phase": len(phases), "requested_parallelism": workers, "wall_ns": time.perf_counter_ns() - then,
                           "shards": shards})
            offset = next_phase
    outputs = [row for phase in phases for shard in phase["shards"] for row in shard["tasks"]]
    assert len(outputs) == 64 and {row["context_id"] for row in outputs} == {doc["context_id"] for doc in documents}
    return {"configuration": configuration, "deadline_seconds": seconds,
            "elapsed_ns": time.perf_counter_ns() - started, "phases": phases,
            "counts": dict(Counter(row["status"] for row in outputs))}


if __name__ == "__main__":
    script, input_path, model_path, seed, seconds, maximum = sys.argv
    source = Path(input_path).read_bytes()
    packet = json.loads(source)
    assert source == canonical_bytes(packet)
    docs = packet["documents"]
    assert len(docs) == 64 and len({doc["context_id"] for doc in docs}) == 64
    seconds, maximum = int(seconds), int(maximum)
    assert 1 <= seconds <= 600 and 0 <= maximum <= 100_000_000
    evidence = {"schema": "chapter4-medium-package-feasibility.1", "scope": "local qualification",
                "input_sha256": "sha256:" + sha256(source).hexdigest(), "model_sha256": "sha256:" + MODEL_HASH,
                "paired_seed": seed, "maximum_transitions_override": maximum,
                "configurations": [run_package(docs, cfg, int(seed), seconds, maximum, model_path) for cfg in CONFIGS]}
    sys.stdout.buffer.write(canonical_bytes(evidence))
