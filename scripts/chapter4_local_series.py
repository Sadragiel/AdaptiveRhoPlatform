"""Run and journal local paired scaling, scheduling and package measurements."""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import multiprocessing
from pathlib import Path
import platform
import random
import time

from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, derive_seed, file_sha256, load_input_manifest
from chapter4_exact_labels import checked_bytes, split_for
from chapter4_walk_detectors import checked_answer, resolve
from chapter4_local_workload import (
    CONFIGS, MODES, ROOT, SIZE, certified_medium, context, digest, fixed_work, initialize, timed_shard, warm,
)

WORKERS = (1, 2, 4, 8)
PHASE_SIZES = (16, 32, 16)
STEPS = 192
DEADLINE_S = 600
ROLES = {"qualification": (2, 1), "main": (30, 10)}


def build_inputs(source, role):
    manifest, source_sha = load_input_manifest(source)
    selection = "test" if role == "main" else "validation"
    eligible = []
    for entry in manifest["entries"]:
        if split_for(entry["context_index"]) != selection:
            continue
        doc = json.loads(checked_bytes(source/entry["context_path"], entry["context_sha256"]))
        if doc.pop("validation_scalar", None) is None or doc["split"] != selection:
            raise ValueError("Unbound input split or context")
        eligible.append(doc)
    eligible.sort(key=lambda doc: (int(doc["subgroup_order"]), doc["context_id"]))
    if len(eligible) != 500:
        raise ValueError("Unexpected accepted cohort")
    inputs = []
    for condition in range(ROLES[role][0]):
        tier = condition % 3
        universe = eligible[500*tier//3:500*(tier+1)//3]
        rng = random.Random(derive_seed(ROOT, role, condition, "condition"))
        documents = rng.sample(universe, SIZE)
        if role == "qualification" and condition == 0:
            # Positive DP fixture, outside the primary timed population.
            seed = derive_seed(ROOT, role, condition, 0, "paired-work")
            witness = next((i for i, doc in enumerate(documents)
                            if any(row[3] for row in fixed_work(doc, range(SIZE), seed, STEPS//2))), None)
            if witness is None:
                raise ValueError("No positive DP batching fixture")
            target = seed % SIZE
            documents[target], documents[witness] = documents[witness], documents[target]
        inputs.append({"condition": condition, "load_band": ("lower", "middle", "upper")[tier],
                       "documents": documents})
    return inputs, source_sha


def write_or_validate(path, payload):
    if path.exists():
        if path.read_bytes() != payload:
            raise ValueError(f"Journal mismatch at {path}")
    else:
        atomic_write(path, payload)


def phase(pool, operation, args):
    started = time.perf_counter_ns()
    jobs = [pool.submit(timed_shard, operation, len(args), x) for x in args]
    lanes = []
    for job in as_completed(jobs):
        lane = job.result()
        lane["received_ns"] = time.perf_counter_ns()
        lanes.append(lane)
    ended = time.perf_counter_ns()
    if len({x["pid"] for x in lanes}) != len(args):
        raise ValueError("Scheduler did not acquire distinct worker processes")
    lane_rows = [row for lane in lanes for row in lane.pop("rows")]
    return {"started_ns": started, "ended_ns": ended, "workers": len(args), "lanes": lanes}, lane_rows


def load_record(path, expected):
    raw = checked_bytes(path, expected)
    record = json.loads(raw)
    if len(record["documents"]) != SIZE:
        raise ValueError("Package cardinality changed")
    return record


def fixed_cell(pool, path, src_sha, seed, plan, steps):
    start = time.perf_counter_ns()
    input_doc = load_record(path, src_sha)
    doc = input_doc["documents"][seed % SIZE]
    phases, rows = [], []
    offset = 0
    for count, workers in plan:
        args = [(doc, list(range(offset+i, offset+count, workers)), seed, steps) for i in range(workers)]
        interval, output = phase(pool, "fixed", args)
        phases.append(interval)
        rows.extend(output)
        offset += count
    rows.sort(key=lambda x: x[0])
    if [x[0] for x in rows] != list(range(SIZE)) or any(x[1] != steps for x in rows):
        raise ValueError("Wrong fixed volume or segment inventory")
    ctx, target = context(doc)
    observed = {}
    verified = set()
    for slot, _, _, batches in rows:
        for batch in batches:
            for _, point, a, b, tag_index in batch:
                state = (point, a, b, tag_index)
                previous = observed.setdefault(point, (slot, state))
                if previous[0] != slot:
                    answer = resolve(previous[1], state, ctx.q)
                    if answer is not None and answer not in verified:
                        checked_answer(ctx, target, answer)
                        verified.add(answer)
    result_sha = digest(rows)
    end = time.perf_counter_ns()
    return {"start_ns": start, "end_ns": end, "phases": phases, "result_sha256": result_sha,
            "input_sha256": src_sha, "steps": SIZE*steps, "dp_records": sum(len(b) for x in rows for b in x[3]),
            "dp_batches": sum(len(x[3]) for x in rows)}, rows


def package_cell(pool, path, src_sha, seed, config, *, medium=False, seconds=DEADLINE_S):
    start = time.perf_counter_ns()
    documents = load_record(path, src_sha)["documents"]
    cutoff = start+int(seconds*1e9)
    workers = (1, 2, 1) if config in ("adaptive_dp", "full") else (2, 2, 2)
    phases, rows = [], []
    offset = 0
    for width, concurrency in zip(PHASE_SIZES, workers, strict=True):
        block = documents[offset:offset+width]
        args = [(block[j::concurrency], config, seed, cutoff, medium) for j in range(concurrency)]
        interval, output = phase(pool, "package", args)
        phases.append(interval)
        rows.extend(output)
        offset += width
    order = {doc["context_id"]: i for i, doc in enumerate(documents)}
    rows.sort(key=lambda x: order[x[0]])
    if [x[0] for x in rows] != list(order):
        raise ValueError("Missing or duplicated package result")
    task_sha = digest(rows)
    end = time.perf_counter_ns()
    return {"start_ns": start, "end_ns": end, "phases": phases, "input_sha256": src_sha,
            "result_sha256": task_sha, "cutoff_ns": cutoff, "task_rows": rows}


def rotate(values, shift):
    shift %= len(values)
    return values[shift:] + values[:shift]


def rows_for_condition(pool, path, role, index, steps):
    source_sha = file_sha256(path)
    for repeat in range(ROLES[role][1]):
        seed = derive_seed(ROOT, role, index, repeat, "paired-work")
        scale, control, packages = {}, {}, {}
        reference = None
        for workers in rotate(WORKERS, index+repeat):
            scale[str(workers)], rows = fixed_cell(pool, path, source_sha, seed, ((SIZE, workers),), steps)
            reference = reference or rows
            if reference != rows:
                raise ValueError("Fixed-work outcome differs across scaling arms")
        for method in rotate(MODES, index+repeat):
            workers = (2, 2, 2) if method == "static_2" else (1, 2, 1)
            control[method], rows = fixed_cell(pool, path, source_sha, seed, tuple(zip(PHASE_SIZES, workers, strict=True)), steps)
            if reference != rows:
                raise ValueError("Controlled work differs despite the held-fixed assignment")
        for config in rotate(CONFIGS, index+repeat):
            packages[config] = package_cell(pool, path, source_sha, seed, config)
        yield {"condition": index, "repeat": repeat, "seed": seed, "fixed_reference": reference,
               "scale": scale, "control": control, "packages": packages}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=ROLES)
    parser.add_argument("source", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--qualification", type=Path)
    args = parser.parse_args()
    role = args.role
    here = Path(__file__).parent
    sources = {name: file_sha256(here/name) for name in (Path(__file__).name, "chapter4_local_workload.py", "verify_chapter4_local_series.py")}
    if role == "main":
        if args.qualification is None:
            raise ValueError("Exact qualification is required")
        proof = json.loads((args.qualification/"verified.json").read_bytes())
        if (proof["role"] != "qualification" or proof["qualification_pass"] is not True
                or proof["run_sha256"] != file_sha256(args.qualification/"run.json") or proof["sources"] != sources):
            raise ValueError("Qualification has no matching verified source")
    else:
        proof = None
    inputs, source_sha = build_inputs(args.source, role)
    model_sha = file_sha256(args.model)
    if model_sha != "sha256:70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65":
        raise ValueError("Wrong accepted model")
    steps = STEPS if role == "main" else STEPS//2
    binding = {"role": role, "dataset_sha256": source_sha, "model_sha256": model_sha, "sources": sources,
               "qualification": None if proof is None else file_sha256(args.qualification/"verified.json"),
               "host": platform.platform(), "cpu": platform.processor(), "python": platform.python_version(),
               "size": SIZE, "steps_per_segment": steps, "phase_sizes": PHASE_SIZES, "deadline_s": DEADLINE_S}
    args.out.mkdir(parents=True, exist_ok=True)
    write_or_validate(args.out/"intent.json", canonical_bytes(binding))
    parts, pending = [], []
    for index, input_doc in enumerate(inputs):
        path = args.out/f"input-{index:02}.json"
        raw = canonical_bytes(input_doc)
        write_or_validate(path, raw)
        shard = args.out/f"part-{index:02}.json"
        receipt = args.out/f"part-{index:02}.receipt.json"
        if receipt.exists():
            existing = json.loads(receipt.read_bytes())
            if (existing["binding_sha256"] != digest(binding) or existing["input_sha256"] != file_sha256(path)
                    or existing["condition"] != index or existing["part_sha256"] != file_sha256(shard)):
                raise ValueError("Incompatible accepted local part")
            parts.append(existing)
        else:
            pending.append((index, path, shard, receipt))
    medium_path = args.out/"medium.json"
    if role == "qualification":
        write_or_validate(medium_path, canonical_bytes({"documents": certified_medium()}))
    cs = multiprocessing.get_context("spawn")
    barriers = {w: cs.Barrier(w) for w in WORKERS}
    with ProcessPoolExecutor(max_workers=8, mp_context=cs, initializer=initialize,
                             initargs=(args.model, barriers)) as pool:
        queued = [pool.submit(warm) for _ in WORKERS for _ in range(2)]
        for job in queued:
            job.result(timeout=90)
        for index, path, shard, receipt in pending:
            cells = list(rows_for_condition(pool, path, role, index, steps))
            atomic_write(shard, canonical_bytes(cells))
            existing = {"binding_sha256": digest(binding), "input_sha256": file_sha256(path),
                        "condition": index, "part_sha256": file_sha256(shard), "repeats": len(cells)}
            atomic_write(receipt, canonical_bytes(existing))
            parts.append(existing)
            print(f"paired conditions {len(parts)}/{len(inputs)}", flush=True)
        if role == "qualification" and not (args.out/"medium-results.json").exists():
            mid_sha = file_sha256(medium_path)
            rows = {c: package_cell(pool, medium_path, mid_sha, ROOT, c, medium=True) for c in CONFIGS}
            first = args.out/"input-00.json"
            timeout = package_cell(pool, first, file_sha256(first), ROOT, "full", seconds=0)
            atomic_write(args.out/"medium-results.json", canonical_bytes({"rows": rows, "timeout_fixture": timeout}))
    parts.sort(key=lambda p: p["condition"])
    result = {"binding": binding, "parts": parts, "pairs": len(parts)*ROLES[role][1], "aws_calls": 0}
    if role == "qualification":
        result["medium_sha256"] = file_sha256(medium_path)
        result["medium_results_sha256"] = file_sha256(args.out/"medium-results.json")
    atomic_write(args.out/"run.json", canonical_bytes(result))
    print(json.dumps({"role": role, "pairs": result["pairs"], "run_sha256": file_sha256(args.out/"run.json")}), flush=True)


if __name__ == "__main__":
    main()
