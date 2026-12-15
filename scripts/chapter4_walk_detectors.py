"""Paired component benchmarks for dissertation Tables 4.7 and 4.8."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import dataclass
from functools import partial
import hashlib
import io
import json
import math
from pathlib import Path
import platform
import random
from statistics import fmean
import time

from adaptive_rho.spectral.evaluator import CurveContext, add, multiply, subgroup_states, tag
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, derive_seed, file_sha256, load_input_manifest
from chapter4_exact_labels import COUNTS, RS, checked_bytes, split_for

ROOT = 202612070478
REPEATS = 30
ATTEMPTS = 5
MAX_WORK = 2**24
DP_BITS = 3
STEP_BATCH = 512
STEP_BATCHES = 3
WALKS = ("base", "canonical", "nonbacktrack", "inverse_filter", "short_filter", "combined")
DETECTORS = ("all_states", "floyd", "dp", "dp_floyd")
WALK_NAMES = ("База", "Канонізація", "Заборона зворотного кроку", "Відсів обернених пар",
              "Відсів коротких співвідношень", "Спільний режим")
DETECTOR_NAMES = ("Усі стани", "Флойд", "DP", r"DP $\to$ Флойд")
FIELDS = ("status", "work", "restarts", "uninformative", "answer", "frontier", "peak_records",
          "dp_work", "handoff", "wall_ns", "delay", "buffer_bytes")


def digest(value):
    return "sha256:" + hashlib.sha256(canonical_bytes(value)).hexdigest()


def negate(point, p):
    return None if point is None else (point[0], -point[1] % p)


def paired_starts(context, target, r):
    rng = random.Random(derive_seed(ROOT, context.context_id, r, "paired-starts"))
    return tuple(tuple(make_start(context, target, rng) for _ in range(ATTEMPTS)) for _ in range(REPEATS))


def make_start(context, target, rng):
    a, b = rng.randrange(context.q), rng.randrange(context.q)
    a = a or int(b == 0)
    return (add(multiply(context.generator, a, context.p, context.a),
                multiply(target, b, context.p, context.a), context.p, context.a), a, b, None)


def public_multiples(context, point):
    values = [None]
    for _ in range(1, context.q):
        values.append(add(values[-1], point, context.p, context.a))
    if len(set(values)) != context.q or add(values[-1], point, context.p, context.a) is not None:
        raise ValueError("Not a full subgroup cycle")
    return values


def prepare(context, target, r, constraint, points):
    """Paired proposals with an exact bounded construction for the short filter."""
    q = context.q
    if constraint == "short" and q < 3*r - 1:
        return None, {"reason": "short_relation_cardinality_bound", "proposals": 0, "band_fallback": False}
    if constraint == "inverse" and (q-1)//2 < r:
        return None, {"reason": "inverse_cardinality_bound", "proposals": 0, "band_fallback": False}
    gp, tq = points, public_multiples(context, target)
    index = {point: i for i, point in enumerate(points)}
    half = pow(2, -1, q)
    rng = random.Random(derive_seed(ROOT, context.context_id, r, "shared-table-proposals"))
    proposals = []
    seen = {0}

    def choose(band=None):
        chosen, slots, forbidden = [], set(), set()
        for i in range(64*q):
            if i == len(proposals):
                a, b = rng.randrange(q), rng.randrange(q)
                point = add(gp[a], tq[b], context.p, context.a)
                slot = index[point]
                proposal = (point, a, b, slot) if slot not in seen else None
                seen.add(slot)
                proposals.append(proposal)
            proposal = proposals[i]
            if proposal is None:
                continue
            point, a, b, slot = proposal
            if slot in forbidden or (band is not None and slot not in band):
                continue
            if constraint in ("inverse", "short"):
                forbidden.add(-slot % q)
            if constraint == "short":
                if 3*slot % q == 0:
                    continue
                forbidden.update((-slot - other) % q for other in slots | {slot})
                forbidden.add(-slot*half % q)
                if any((2*slot+other) % q == 0 for other in slots):
                    raise ValueError("Short relation escaped greedy guard")
            slots.add(slot)
            chosen.append((point, a, b))
            if len(chosen) == r:
                return tuple(chosen)
        return None

    chosen = choose()
    fallback = chosen is None and constraint == "short"
    if fallback:
        stride = 1 + derive_seed(ROOT, context.context_id, r, "short-band") % (q-1)
        band = {i*stride % q for i in range(1, (q-1)//3+1)}
        chosen = choose(band)
    if chosen is None:
        raise ValueError("Feasible increment table exhausted its deterministic proposal bound")
    return chosen, {"reason": None, "proposals": len(proposals), "band_fallback": fallback}


def canonicalize(state, p, q):
    point, a, b, last = state
    if point is not None and point[1] > p-point[1]:
        return (point[0], p-point[1]), -a % q, -b % q, last
    return state


def affine_advance(context, table, canonical, nonbacktrack):
    p, q, r = context.p, context.q, len(table)
    inverse = tuple(negate(row[0], p) for row in table)

    def advance(state):
        point, a, b, last = state
        j = tag(point, r)
        if nonbacktrack and last is not None and table[j][0] == inverse[last]:
            # Distinct table points imply exactly one possible inverse.
            j = (j+1) % r
        delta, da, db = table[j]
        next_state = add(point, delta, p, context.a), (a+da) % q, (b+db) % q, j
        return canonicalize(next_state, p, q) if canonical else next_state

    return advance


def distinguished(point):
    if point is None:
        return False
    x = point[0]
    return hashlib.sha256(x.to_bytes(max(1, (x.bit_length()+7)//8), "big")).digest()[0] >> (8-DP_BITS) == 0


def resolve(left, right, q):
    if left[0] != right[0]:
        raise ValueError("Collision uses different points")
    denominator = (right[2] - left[2]) % q
    return (left[1] - right[1])*pow(denominator, -1, q) % q if denominator else None


@dataclass(frozen=True)
class DrainedEpoch:
    config: str
    checkpoint: tuple
    work: int
    active: int
    pending: int
    acknowledged: bool

    def verify(self, config, pinned, compatible):
        if (not compatible or self.config != config or self.checkpoint != pinned or self.work <= 0
                or self.active != 0 or self.pending != 0 or not self.acknowledged):
            raise ValueError("Missing compatible drained DP epoch")
        return digest((self.config, self.checkpoint, self.work, self.active, self.pending, self.acknowledged))


def stored_episode(start, advance, q, limit, marker, stateful):
    """Synchronous lane. DP records are consumed before advancing again."""
    store = {}
    current = start
    if marker is None or marker(current[0]):
        store[current[0]] = (current,)
    peak = len(store) + 1
    uninformative = 0
    for steps in range(1, limit+1):
        current = advance(current)
        if marker is not None and not marker(current[0]):
            continue
        previous = store.get(current[0], ())
        for old in previous:
            answer = resolve(old, current, q)
            if answer is not None:
                return answer, current, steps, peak, uninformative, True
        if previous:
            uninformative += 1
            if not stateful or any(old[3] == current[3] for old in previous):
                return None, current, steps, peak, uninformative, True
        store[current[0]] = previous + (current,)
        peak = max(peak, len(store) + 1 if not stateful else peak + 1)
    return None, current, limit, peak, uninformative, False


def floyd_episode(start, advance, q, budget, round_limit):
    slow = fast = start
    for i in range(1, min(round_limit, budget//3)+1):
        slow = advance(slow)
        fast = advance(advance(fast))
        if slow[0] == fast[0]:
            return resolve(slow, fast, q), i, True
    return None, min(round_limit, budget//3), False


def run(detector, starts, advance, q, config, verify, *, marker=distinguished, stateful=False, max_work=MAX_WORK):
    if stateful and detector != "all_states":
        raise ValueError("Stateful walk requires all-state reference detector")
    root = math.isqrt(q-1)+1
    work = uninformative = peak = dp_work = 0
    handoff = None
    for restart, start in enumerate(starts):
        remaining = max_work - work
        method = detector if detector != "dp_floyd" or restart == 0 else "floyd"
        if remaining < (3 if method == "floyd" else 1):
            return "work_limit", work, restart, uninformative, None, None, peak, dp_work, handoff
        episode_dp = 0
        if method in ("all_states", "dp", "dp_floyd"):
            cap = q*(max(RS)+1)+1 if method == "all_states" and stateful else q+1
            if method == "dp":
                cap = 8*root
            elif method == "dp_floyd":
                cap = root
            accept = None if method == "all_states" else marker
            answer, pinned, elapsed, slots, misses, closed = stored_episode(
                start, advance, q, min(remaining, cap), accept, stateful)
            work += elapsed
            uninformative += misses
            peak = max(peak, slots)
            if method != "all_states":
                episode_dp = elapsed
                dp_work += elapsed
            if answer is not None:
                verify(answer)
                return "solved", work, restart, uninformative, answer, elapsed, peak, dp_work, handoff
            if method != "dp_floyd" or closed or max_work-work < 3:
                continue
            # stored_episode owns the single worker and its store. Returning
            # releases both, with synchronous acceptance and no outstanding DP.
            handoff = DrainedEpoch(config, pinned, elapsed, 0, 0, True).verify(config, pinned, not stateful)
            start = pinned
        answer, rounds, collision = floyd_episode(start, advance, q, max_work-work, q+1)
        work += 3*rounds
        peak = max(peak, 2)
        if answer is not None:
            verify(answer)
            return "solved", work, restart, uninformative, answer, episode_dp+2*rounds, peak, dp_work, handoff
        uninformative += int(collision)
    status = "work_limit" if max_work-work < (3 if detector in ("floyd", "dp_floyd") else 1) else "restart_limit"
    return status, work, len(starts)-1, uninformative, None, None, peak, dp_work, handoff


def repeat_depth(start, advance, frontier, stateful):
    seen = set()
    for depth in range(frontier+1):
        key = (start[0], start[3]) if stateful else start[0]
        if key in seen:
            return depth
        seen.add(key)
        if depth != frontier:
            start = advance(start)
    raise ValueError("Solved detector never encountered a repeated state")


def checked_answer(context, target, answer):
    if not 0 <= answer < context.q or multiply(context.generator, answer, context.p, context.a) != target:
        raise ValueError("Candidate answer does not satisfy kP=Q")


def record_bytes(context, r):
    field_bytes = (context.p.bit_length()+7)//8
    scalar_bytes = (context.q.bit_length()+7)//8
    return 1 + 2*field_bytes + 2*scalar_bytes + (r.bit_length()+7)//8


def run_group(context, target, points, r, index):
    paired = paired_starts(context, target, r)
    tables, prepares = {}, {}
    for constraint in ("base", "inverse", "short"):
        begin = time.perf_counter_ns()
        tables[constraint], stats = prepare(context, target, r, constraint, points)
        prepares[constraint] = stats | {"ns": time.perf_counter_ns()-begin}
    layouts = {}
    for name in WALKS:
        kind = {"inverse_filter": "inverse", "short_filter": "short"}.get(name, "base")
        table = tables[kind]
        canon = name in ("canonical", "combined")
        nb = name in ("nonbacktrack", "combined")
        configurations = (kind, canon, nb)
        if table is None:
            layouts[name] = configurations, None, None, None
            continue
        advance = affine_advance(context, table, canon, nb)
        starts = tuple(tuple(canonicalize(s, context.p, context.q) for s in row) for row in paired) if canon else paired
        layouts[name] = configurations, advance, starts, digest((context.context_id, r, configurations, table))

    constant = record_bytes(context, r)
    # Rotate order to remove fixed warm-up order and batch timer noise.
    timings = defaultdict(list)
    tasks = tuple(name for name in WALKS if layouts[name][1] is not None)
    for batch in range(STEP_BATCHES):
        shift = (index + RS.index(r) + batch) % len(tasks)
        for name in tasks[shift:] + tasks[:shift]:
            _, advance, starts, _ = layouts[name]
            s = starts[batch][0]
            begin = time.perf_counter_ns()
            for _ in range(STEP_BATCH):
                s = advance(s)
            timings[name].append(time.perf_counter_ns()-begin)

    walk, detectors = defaultdict(list), defaultdict(list)
    verifier = partial(checked_answer, context, target)
    for repeat in range(REPEATS):
        for methods, outputs in ((WALKS, walk), (DETECTORS, detectors)):
            shift = (index + RS.index(r) + repeat) % len(methods)
            for method in methods[shift:] + methods[:shift]:
                layout = method if methods is WALKS else "base"
                _, advance, starts, config = layouts[layout]
                if advance is None:
                    outputs[method].append(["infeasible", 0, 0, 0, None, None, 0, 0, None, None, None, 0])
                    continue
                stateful = layout in ("nonbacktrack", "combined")
                start = time.perf_counter_ns()
                row = run("all_states" if methods is WALKS else method, starts[repeat], advance, context.q,
                          config, verifier, stateful=stateful)
                wall = time.perf_counter_ns()-start
                status, _, restart, _, _, frontier, peak, *_ = row
                delay = (frontier - repeat_depth(starts[repeat][restart], advance, frontier, False)
                         if methods is DETECTORS and status == "solved" else None)
                outputs[method].append([*row, wall, delay, peak*constant])
    return {"index": index, "context_id": context.context_id, "r": r, "q": context.q, "p": context.p,
            "starts_sha256": digest(paired), "tables": tables, "prepares": prepares,
            "configs": {k: v[3] for k, v in layouts.items()}, "step_batches_ns": timings,
            "walk": walk, "detectors": detectors}


def csv_bytes(rows):
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8")


def aggregate(groups):
    walks, detectors = [], []
    for r in RS:
        cohort = [g for g in groups if g["r"] == r]
        match = [(g, i) for g in cohort for i in range(REPEATS)
                 if all(g["walk"][key][i][0] == "solved" for key in WALKS)]
        match_groups = {g["index"] for g, _ in match}
        if not match:
            raise ValueError(f"No complete paired comparisons at r={r}")
        base_work = fmean(g["walk"]["base"][i][1]/math.sqrt(g["q"]) for g, i in match)
        step_groups = [g for g in cohort if g["index"] in match_groups]
        base_step = fmean(n/STEP_BATCH for g in step_groups for n in g["step_batches_ns"]["base"])
        for name in WALKS:
            raw = [x for g in cohort for x in g["walk"][name]]
            counts = Counter(x[0] for x in raw)
            work = fmean(g["walk"][name][i][1]/math.sqrt(g["q"]) for g, i in match)
            step = fmean(n/STEP_BATCH for g in step_groups for n in g["step_batches_ns"][name])
            kind = {"inverse_filter": "inverse", "short_filter": "short"}.get(name, "base")
            walks.append(dict(r=r, variant=name, normalized_work=work, reduction_percent=100*(1-work/base_work),
                              step_ns=step, relative_step=step/base_step, relative_total=(work/base_work)*(step/base_step),
                              mean_table_prepare_ms=fmean(g["prepares"][kind]["ns"]/1e6 for g in cohort
                                                          if g["tables"][kind] is not None),
                              matched_trials=len(match), matched_contexts=len(match_groups), attempts=len(raw),
                              solved=counts["solved"], infeasible=counts["infeasible"],
                              restart_limit=counts["restart_limit"], work_limit=counts["work_limit"]))
    matched = sum(all(g["detectors"][name][i][0] == "solved" for name in DETECTORS)
                  for g in groups for i in range(REPEATS))
    for name in DETECTORS:
        raw = [(g, row) for g in groups for row in g["detectors"][name]]
        counts = Counter(row[0] for _, row in raw)
        success = [(g, row) for g, row in raw if row[0] == "solved"]
        paired = [(g, g["detectors"][name][i]) for g in groups for i in range(REPEATS)
                  if all(g["detectors"][key][i][0] == "solved" for key in DETECTORS)]
        detectors.append(dict(detector=name, normalized_work=fmean(row[1]/math.sqrt(g["q"]) for g, row in success),
                              normalized_delay=fmean(row[10]/math.sqrt(g["q"]) for g, row in success),
                              mean_ms=fmean(row[9]/1e6 for _, row in success),
                              mean_peak_buffer_kib=fmean(row[11]/1024 for _, row in raw),
                              solved_percent=100*len(success)/len(raw), attempts=len(raw), solved=len(success),
                              restart_limit=counts["restart_limit"], work_limit=counts["work_limit"],
                              uninformative=sum(row[3] for _, row in raw),
                              switches=sum(row[8] is not None for _, row in raw),
                              matched_trials=matched,
                              matched_normalized_work=fmean(row[1]/math.sqrt(g["q"]) for g, row in paired)))
    return walks, detectors


def latex_bytes(rows, names, fields, precisions, headers):
    suffix = r" \\"
    lines = [r"\begin{tabular}{l" + "r"*len(fields) + "}", r"\hline", " & ".join(headers) + suffix, r"\hline"]
    for name, row in zip(names, rows, strict=True):
        cells = [name, *(f"{row[k]:.{p}f}".replace(".", ",") for k, p in zip(fields, precisions, strict=True))]
        lines.append(" & ".join(cells) + suffix)
    lines.extend([r"\hline", r"\end{tabular}"])
    return ("\n".join(lines)+"\n").encode("utf-8")


def files(walks, detectors):
    return {"table-4.7.csv": csv_bytes(walks), "table-4.8.csv": csv_bytes(detectors),
            "table-4.7.tex": latex_bytes([x for x in walks if x["r"] == 16], WALK_NAMES,
                ("normalized_work", "reduction_percent", "relative_step", "relative_total"), (4, 2, 3, 3),
                ("Конфігурація", r"$L/\sqrt{N}$", r"Скорочення, \%", "Відносний час переходу", "Відносний сумарний час")),
            "table-4.8.tex": latex_bytes(detectors, DETECTOR_NAMES,
                ("normalized_work", "normalized_delay", "mean_ms", "mean_peak_buffer_kib", "solved_percent"),
                (3, 3, 3, 3, 2), ("Детектор", r"$L/\sqrt{N}$", r"Затримка / $\sqrt{N}$", "Час, мс", "Буфер, KiB", r"Розв’язано, \%"))}


def inventory(source, role):
    manifest, sha = load_input_manifest(source)
    entries = [e for e in manifest["entries"] if split_for(e["context_index"]) == "test"]
    if manifest["split_context_counts"] != COUNTS[role] or len(entries) != COUNTS[role]["test"]:
        raise ValueError("Mismatched TEST cohort")
    return entries, sha


def load_context(source, entry):
    document = json.loads(checked_bytes(source/entry["context_path"], entry["context_sha256"]))
    if document["split"] != "test":
        raise ValueError("Non-TEST member in paired cohort")
    context = CurveContext.from_document(document)
    target = int(document["target"]["x"]), int(document["target"]["y"])
    return context, target, subgroup_states(context)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=COUNTS)
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    entries, sha = inventory(args.source, args.role)
    args.out.mkdir(parents=True, exist_ok=True)
    binding = {"role": args.role, "dataset_sha256": sha, "code_sha256": file_sha256(Path(__file__)),
               "python": platform.python_version(), "host": platform.platform(), "seed": ROOT, "rs": RS,
               "repeats": REPEATS, "attempts": ATTEMPTS, "max_work": MAX_WORK, "dp_bits": DP_BITS, "fields": FIELDS}
    intent = args.out/"intent.json"
    if intent.exists() and intent.read_bytes() != canonical_bytes(binding):
        raise ValueError("Benchmark intent has changed")
    if not intent.exists():
        atomic_write(intent, canonical_bytes(binding))
    parts, groups = [], []
    for number, lo in enumerate(range(0, len(entries), 10)):
        chunk = entries[lo:lo+10]
        shard = args.out/f"part-{number:03}.json"
        receipt_path = args.out/f"part-{number:03}.receipt.json"
        indices = [e["context_index"] for e in chunk]
        if receipt_path.exists():
            receipt = json.loads(receipt_path.read_bytes())
            if (receipt["binding"] != json.loads(canonical_bytes(binding)) or receipt["name"] != shard.name
                    or receipt["indices"] != indices):
                raise ValueError("Unexpected completed benchmark part")
            batch = json.loads(checked_bytes(shard, receipt["sha256"]))
        else:
            batch = [run_group(*load_context(args.source, e), r, e["context_index"]) for e in chunk for r in RS]
            atomic_write(shard, canonical_bytes(batch))
            receipt = {"name": shard.name, "binding": binding, "indices": indices, "sha256": file_sha256(shard)}
            atomic_write(receipt_path, canonical_bytes(receipt))
        parts.append(receipt)
        groups.extend(batch)
        print(f"paired contexts {lo+len(chunk)}/{len(entries)}", flush=True)
    walks, detectors = aggregate(groups)
    outputs = files(walks, detectors)
    for name, payload in outputs.items():
        atomic_write(args.out/name, payload)
    proof = {"binding": binding, "parts": parts, "contexts": len(entries), "groups": len(groups),
             "walk_rows": sum(x["attempts"] for x in walks), "detector_rows": sum(x["attempts"] for x in detectors),
             "output_sha256": {name: file_sha256(args.out/name) for name in outputs}, "aws_calls": 0}
    atomic_write(args.out/"result.json", canonical_bytes(proof))
    print(json.dumps({k: proof[k] for k in ("contexts", "groups", "walk_rows", "detector_rows")}), flush=True)


if __name__ == "__main__":
    main()
