"""Readback of paired trajectories using a separate subgroup-index reference."""
from __future__ import annotations

import argparse
from collections import Counter
import itertools
import json
import math
from pathlib import Path

from adaptive_rho.spectral.evaluator import add, multiply, tag
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, file_sha256
from chapter4_exact_labels import checked_bytes
from chapter4_walk_detectors import (
    ATTEMPTS, DETECTORS, DP_BITS, MAX_WORK, REPEATS, RS, STEP_BATCHES, WALKS, DrainedEpoch,
    aggregate, canonicalize, checked_answer, digest, distinguished, files, inventory, load_context,
    paired_starts, prepare, record_bytes, run,
)


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def reference_map(context, points, index, table, canonical, stateful):
    r, q = len(table), context.q
    deltas = tuple(index[point] for point, *_ in table)
    tags = tuple(tag(point, r) for point in points)
    canon = tuple(point is not None and 2*point[1] > context.p for point in points)

    def step(s):
        i, a, b, last = s
        k = tags[i]
        if stateful and last is not None:
            while (deltas[k] + deltas[last]) % q == 0:
                k = (k + 1) % r
        current = (i + deltas[k]) % q
        a, b = (a+table[k][1]) % q, (b+table[k][2]) % q
        if canonical and canon[current]:
            return q-current, -a % q, -b % q, k
        return current, a, b, k

    return step


def collision(a, b, q):
    da = (a[1]-b[1]) % q
    db = (b[2]-a[2]) % q
    if not db:
        ensure(not da, "Uninformative collision violates coefficient invariant")
        return None
    # All experiment q are prime. Use Fermat inversion independently.
    return da*pow(db, q-2, q) % q


def reference(detector, starts, step, points, flags, config, stateful, *, max_work=MAX_WORK):
    q = len(points)
    scale = math.ceil(math.sqrt(q))
    total = misses = peak = dp_steps = 0
    boundary = None
    for n, start in enumerate(starts):
        method = "floyd" if n and detector == "dp_floyd" else detector
        limit = max_work-total
        if limit < (3 if method == "floyd" else 1):
            return ("work_limit", total, n, misses, None, None, peak, dp_steps, boundary), None
        depth = 0
        trail = [start]

        def follow(depth):
            while len(trail) <= depth:
                trail.append(step(trail[-1]))
            return trail[depth]

        def solved(answer, end):
            seen = set()
            for i, state in enumerate(trail):
                if state[0] in seen:
                    delay = end-i
                    break
                seen.add(state[0])
            else:
                raise ValueError("Solution without a repeated point")
            return ("solved", total, n, misses, answer, end, peak, dp_steps, boundary), delay

        if method != "floyd":
            caps = {"all_states": q*((max(RS)+1) if stateful else 1)+1, "dp": 8*scale, "dp_floyd": scale}
            positions = {}
            count = 0
            closed = False
            for depth in range(min(limit, caps[method])+1):
                current = follow(depth)
                total += int(depth > 0)
                dp_steps += int(depth > 0 and method != "all_states")
                peak = max(peak, count+1)
                if method != "all_states" and not flags[current[0]]:
                    continue
                found = positions.get(current[0], [])
                for prior in found:
                    answer = collision(trail[prior], current, q)
                    if answer is not None:
                        return solved(answer, depth)
                if found:
                    misses += 1
                    if not stateful or any(trail[prior][3] == current[3] for prior in found):
                        closed = True
                        break
                positions[current[0]] = found + [depth]
                count += 1
                peak = max(peak, count+1)
            if method != "dp_floyd" or closed or max_work-total < 3:
                continue
            slot, a, b, tag_index = trail[depth]
            boundary = digest((config, (points[slot], a, b, tag_index), depth, 0, 0, True))
        rounds = min(q+1, (max_work-total)//3)
        peak = max(peak, 2)
        for k in range(1, rounds+1):
            slow, fast = follow(depth+k), follow(depth+2*k)
            total += 3
            if slow[0] == fast[0]:
                answer = collision(slow, fast, q)
                if answer is not None:
                    return solved(answer, depth+2*k)
                misses += 1
                break
    remaining = max_work-total
    status = "work_limit" if remaining < (3 if detector in ("floyd", "dp_floyd") else 1) else "restart_limit"
    return (status, total, len(starts)-1, misses, None, None, peak, dp_steps, boundary), None


def verify_table(context, target, points, index, table, kind, r):
    if table is None:
        ensure(kind == "short" and context.q < 3*r-1, "Unproved infeasible table")
        return
    q, p, curve_a = context.q, context.p, context.a
    ensure(len(table) == r, "Increment table size changed")
    slots = [index[tuple(row[0])] for row in table]
    ensure(0 not in slots and len(set(slots)) == r, "Zero or repeated increment")
    for (point, a, b) in table:
        ensure(0 <= a < q and 0 <= b < q and tuple(point) == add(multiply(context.generator, a, p, curve_a),
               multiply(target, b, p, curve_a), p, curve_a), "Invalid public increment binding")
    if kind in ("inverse", "short"):
        ensure(not any(sum(s) % q == 0 for s in itertools.combinations_with_replacement(slots, 2)), "Inverse pair survived")
    if kind == "short":
        ensure(not any(sum(s) % q == 0 for s in itertools.combinations_with_replacement(slots, 3)), "Short relation survived")


def verify_group(context, target, points, entry, r, group):
    q = context.q
    ensure((group["index"], group["context_id"], group["r"], group["q"], group["p"]) == (
        entry["context_index"], context.context_id, r, q, context.p), "Reordered or foreign group")
    index = {p: i for i, p in enumerate(points)}
    ensure(len(index) == q, "Subgroup points are not bijective")
    starts = paired_starts(context, target, r)
    ensure(group["starts_sha256"] == digest(starts), "Shared starts do not match")
    for kind in ("base", "inverse", "short"):
        table = group["tables"][kind]
        verify_table(context, target, points, index, table, kind, r)
        expected, prep = prepare(context, target, r, kind, points)
        ensure(digest(table) == digest(expected) and group["prepares"][kind]["ns"] > 0 and all(
            group["prepares"][kind][k] == v for k, v in prep.items()), "Paired proposal or feasibility evidence differs")
    flags = [distinguished(p) for p in points]
    width = record_bytes(context, r)
    counts = Counter()
    for series, names in (("walk", WALKS), ("detectors", DETECTORS)):
        ensure(set(group[series]) == set(names), "Missing or foreign benchmark method")
        for name in names:
            variant = name if series == "walk" else "base"
            kind = {"inverse_filter": "inverse", "short_filter": "short"}.get(variant, "base")
            canonical = variant in ("canonical", "combined")
            stateful = variant in ("nonbacktrack", "combined")
            table = group["tables"][kind]
            rows = group[series][name]
            ensure(len(rows) == REPEATS, "Missing paired repetitions")
            if table is None:
                ensure(group["configs"][variant] is None and variant not in group["step_batches_ns"]
                       and all(x == ["infeasible", 0, 0, 0, None, None, 0, 0, None, None, None, 0] for x in rows),
                       "Infeasible table acquired search work")
                counts[f"{series}_infeasible"] += len(rows)
                continue
            timings = group["step_batches_ns"][variant]
            ensure(len(timings) == STEP_BATCHES and all(type(n) is int and n > 0 for n in timings), "Invalid batch timings")
            config = digest((context.context_id, r, (kind, canonical, stateful), table))
            ensure(config == group["configs"][variant], "Configuration digest mismatch")
            step = reference_map(context, points, index, [(tuple(p), a, b) for p, a, b in table], canonical, stateful)
            checked = set()
            for repeat, actual in enumerate(rows):
                ss = starts[repeat]
                if canonical:
                    ss = [canonicalize(s, context.p, q) for s in ss]
                ss = [(index[s[0]], *s[1:]) for s in ss]
                reference_row, delay = reference("all_states" if series == "walk" else name,
                                                 ss, step, points, flags, config, stateful)
                expected = [*reference_row, actual[9], delay if series == "detectors" else None, reference_row[6]*width]
                ensure(type(actual[9]) is int and actual[9] > 0 and actual == expected,
                       f"Reference mismatch {context.context_id} r={r} {name} repeat={repeat}: {actual} != {expected}")
                if actual[4] is not None and actual[4] not in checked:
                    checked_answer(context, target, actual[4])
                    checked.add(actual[4])
                counts[f"{series}_{actual[0]}"] += 1
                counts["switches"] += int(actual[8] is not None)
    return counts


def rejected(operation):
    try:
        operation()
    except ValueError:
        return
    raise ValueError("Negative qualification fixture was accepted")


def qualification():
    cfg = "sha256:" + "1"*64
    seed = (None, 0, 0, None)
    boundary = DrainedEpoch(cfg, seed, 2, 0, 0, True)
    boundary.verify(cfg, seed, True)
    rejected(lambda: boundary.verify(cfg+"2", seed, True))
    rejected(lambda: boundary.verify(cfg, seed, False))
    rejected(lambda: boundary.verify(cfg, (None, 1, 0, None), True))
    for flags in ((1, 0, True), (0, 1, True), (0, 0, False)):
        rejected(lambda: DrainedEpoch(cfg, seed, 2, *flags).verify(cfg, seed, True))
    def step(state):
        _, a, b, _ = state
        return None, (a+3) % 7, (b+1) % 7, 0

    def validate(answer):
        ensure(answer == 4, "Toy verified scalar differs")

    result = run("floyd", (seed,), step, 7, cfg, validate, max_work=3)
    ensure(result[:5] == ("solved", 3, 0, 0, 4), "Floyd did not include exactly three initial transitions")
    ensure(run("floyd", (seed,), step, 7, cfg, validate, max_work=2)[0:2] == ("work_limit", 0), "Floyd overspent")
    ensure(run("all_states", (seed,), step, 7, cfg, validate, max_work=1)[0:5] == ("solved", 1, 0, 0, 4),
           "All-state detector missed toy collision")
    hybrid = run("dp_floyd", (seed,), step, 7, cfg, validate, marker=lambda _: False)
    ensure(hybrid[0:5] == ("solved", 6, 0, 0, 4) and hybrid[7] == 3 and hybrid[8], "Hybrid accounting differs")
    ensure(run("dp", (seed,)*ATTEMPTS, step, 7, cfg, validate, marker=lambda _: False,
               max_work=4)[0:2] == ("work_limit", 4), "DP overspent")
    rejected(lambda: run("dp_floyd", (seed,), step, 7, cfg, validate, stateful=True))
    return 12


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("qualification", "main"))
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    checks = qualification()
    expected, source_sha = inventory(args.source, args.role)
    result = json.loads((args.out/"result.json").read_bytes())
    binding = result["binding"]
    ensure(binding["role"] == args.role and binding["dataset_sha256"] == source_sha and
           canonical_bytes(binding) == (args.out/"intent.json").read_bytes() and
           binding["code_sha256"] == file_sha256(Path(__file__).with_name("chapter4_walk_detectors.py")) and
           binding["dp_bits"] == DP_BITS and result["aws_calls"] == 0, "Run binding changed")
    ensure(len(result["parts"]) == (len(expected)+9)//10, "Unexpected part count")
    totals, groups = Counter(), []
    for i, receipt in enumerate(result["parts"]):
        chunk = expected[10*i:10*i+10]
        ensure(receipt["name"] == f"part-{i:03}.json" and receipt["binding"] == binding and
               receipt["indices"] == [e["context_index"] for e in chunk] and receipt == json.loads(
                   (args.out/f"part-{i:03}.receipt.json").read_bytes()), "Part receipt differs")
        batch = json.loads(checked_bytes(args.out/receipt["name"], receipt["sha256"]))
        ensure(len(batch) == 3*len(chunk), "Part group count differs")
        for j, e in enumerate(chunk):
            ctx, target, points = load_context(args.source, e)
            for k, r in enumerate(RS):
                totals.update(verify_group(ctx, target, points, e, r, batch[3*j+k]))
        groups.extend(batch)
        if (i+1) % 5 == 0 or i+1 == len(result["parts"]):
            print(f"reference contexts {10*i+len(chunk)}/{len(expected)}", flush=True)
    ensure(totals["switches"] > 0 and totals["detectors_solved"] > 0 and totals["walk_solved"] > 0, "Missing positive coverage")
    ensure(result["walk_rows"] == len(groups)*REPEATS*len(WALKS) == sum(n for k,n in totals.items() if k.startswith("walk_")) and
           result["detector_rows"] == len(groups)*REPEATS*len(DETECTORS) == sum(n for k,n in totals.items() if k.startswith("detectors_")),
           "Missing outcome counts")
    for name, expected_bytes in files(*aggregate(groups)).items():
        ensure(checked_bytes(args.out/name, result["output_sha256"][name]) == expected_bytes, "Export changed on render replay")
    proof = {"role": args.role, "cases": checks, "contexts": len(expected), "groups": len(groups),
             "walk_rows": result["walk_rows"], "detector_rows": result["detector_rows"],
             "outcomes": totals, "result_sha256": file_sha256(args.out/"result.json")}
    atomic_write(args.out/"independent-readback.json", canonical_bytes(proof))
    print(json.dumps(proof), flush=True)


if __name__ == "__main__":
    main()
