"""Independently audit local 4.9–4.12 raw work, intervals and accepted answers."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import random
from statistics import fmean, stdev

from adaptive_rho.spectral.evaluator import add, multiply, tag
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, derive_seed, file_sha256
from chapter4_exact_labels import checked_bytes
from chapter4_local_series import PHASE_SIZES, ROLES, WORKERS, build_inputs, load_record
from chapter4_local_workload import CONFIGS, MODES, ROOT, SIZE, context, digest, dp, make_start, projective_add, public_table
from chapter4_walk_detectors import csv_bytes, latex_bytes

NAMES = ("Базова", "Спектральна", "Арифметика й блукання", "Статичний DP", "Адаптивний DP", "Повна система")
STATUS = {"solved", "work_limit", "uninformative", "timeout", "selection_failed"}
SECOND = 10**9
FIXED = 0.002
RATE = 0.00005
LIMIT_NS = 400*SECOND


def ensure(ok, message):
    if not ok:
        raise ValueError(message)


def reference_mul(point, k, mod, ca):
    state = None
    for digit in bin(k)[2:]:
        state = reference_sum(state, state, mod, ca)
        if digit == "1":
            state = reference_sum(state, point, mod, ca)
    return state


def reference_sum(left, right, mod, ca):
    if left is None or right is None:
        return right if left is None else left
    x1, y1 = left
    x2, y2 = right
    if x1 == x2:
        if (y1+y2) % mod == 0:
            return None
        num, den = 3*x1*x1+ca, 2*y1
    else:
        num, den = y2-y1, x2-x1
    slope = num*pow(den % mod, mod-2, mod) % mod
    x = (slope*slope-x1-x2) % mod
    return x, (slope*(x1-x)-y1) % mod


def audit_times(cell, shape):
    beginning, ending = cell["start_ns"], cell["end_ns"]
    ensure(ending > beginning and len(cell["phases"]) == len(shape), "Empty timing envelope")
    path_len = active = max_concurrency = 0
    cursor = beginning
    for p, w in zip(cell["phases"], shape, strict=True):
        start, end, lanes = p["started_ns"], p["ended_ns"], p["lanes"]
        ensure(cursor <= start < end <= ending and p["workers"] == w == len(lanes) == len({l["pid"] for l in lanes}),
               "Phase, PID or width mismatches")
        longest = arrival = 0
        wave = []
        for l in lanes:
            a, b, c = l["started_ns"], l["ended_ns"], l["received_ns"]
            ensure(start <= a < b <= c <= end and l["pid"] > 0, "Worker interval outside its phase")
            # DAG fork edges: dispatch delay, active lane, and delivery delay.
            longest = max(longest, (a-start)+(b-a)+(c-b))
            arrival = max(arrival, c)
            wave.extend(((a, 1), (b, -1)))
            active += b-a
        path_len += start-cursor + longest + (end-arrival)
        cursor = end
        live = volume = 0
        previous = start
        for at, direction in sorted(wave):
            volume += live*(at-previous)
            live += direction
            max_concurrency = max(max_concurrency, live)
            previous = at
        ensure(live == 0 and volume == sum(l["ended_ns"]-l["started_ns"] for l in lanes), "Interval sweep changed worker-seconds")
    path_len += ending-cursor
    ensure(path_len == ending-beginning and active <= max(shape)*path_len and max_concurrency == max(shape),
           "Critical path or simultaneous capacity mismatches")
    return {"wall_ns": ending-beginning, "critical_ns": path_len, "active_ns": active, "peak_workers": max_concurrency}


def validate_fixed(reference, doc, seed, steps):
    ensure(len(reference) == SIZE, "Fixed reference omits a segment")
    ctx, target = context(doc)
    inc = public_table(ctx, target, 0)
    # This cache holds repeat evaluations of the same affine map outside timed work.
    edges = {}
    for slot, actual in enumerate(reference):
        before = make_start(ctx, target, random.Random(derive_seed(ROOT, ctx.context_id, seed, slot, "fixed-segment")))
        p, a, b, last = before
        marked = []
        for i in range(1, steps+1):
            if p not in edges:
                j = tag(p, len(inc))
                point, da, db = inc[j]
                after = reference_sum(p, point, ctx.p, ctx.a)
                edges[p] = (after, da, db, j, dp(after, 8))
            p, da, db, last, hit = edges[p]
            a, b = (a+da) % ctx.q, (b+db) % ctx.q
            if hit:
                marked.append([i, p, a, b, last])
        expected = [slot, steps, [p, a, b, last], [marked[i:i+16] for i in range(0, len(marked), 16)]]
        ensure(canonical_bytes(actual) == canonical_bytes(expected), "Fixed-work endpoint or DP submission differs")


def verify_package(cell, config, documents, src_sha, answers, deadline_s, *, medium=False):
    shape = (1, 2, 1) if config in ("adaptive_dp", "full") else (2, 2, 2)
    metrics = audit_times(cell, shape)
    rows = cell["task_rows"]
    ensure(len(rows) == SIZE and cell["result_sha256"] == digest(rows) and cell["input_sha256"] == src_sha
           and cell["cutoff_ns"]-cell["start_ns"] == deadline_s*SECOND, "Package row hashes or cutoff differ")
    counts = Counter()
    for row, doc in zip(rows, documents, strict=True):
        identifier, status, answer, work, hits, ordinal, table_sha, memory, prep, solve = row
        ensure(identifier == doc["context_id"] and status in STATUS and type(work) is int and
               0 <= hits <= work and min(prep, solve) >= 0 and memory > 0,
               "Task identity, timing, work, or memory differs")
        q = int(doc["subgroup_order"])
        horizon = 192 if medium else min(65536, 9*math.ceil(math.sqrt(q)))
        use_dp = CONFIGS.index(config) >= 3
        ensure(work <= horizon*(24 if use_dp else 4) and (use_dp or (work % 3 == 0 and hits == 0)), "Task exceeded transition budget")
        if status == "solved":
            ensure(type(answer) is int and 0 <= answer < q and work > 0, "Invalid accepted answer")
            if identifier not in answers:
                ctx, target = context(doc)
                ensure(reference_mul(ctx.generator, answer, ctx.p, ctx.a) == target, "Independent kP=Q rejected a result")
                answers[identifier] = answer
            ensure(answers[identifier] == answer, "Solved attempts disagree for the same task")
        else:
            ensure(answer is None, "Failure acquired a solution")
        if status == "selection_failed" or (status == "timeout" and ordinal is None):
            ensure(work == 0 and table_sha is None, "Work performed without a selected table")
        else:
            ensure(type(ordinal) is int and 0 <= ordinal < 3 and isinstance(table_sha, str) and len(table_sha) == 71,
                   "Missing selected table evidence")
        counts[status] += 1
    return metrics | {"counts": counts, "rss_bytes": max(x[7] for x in rows), "steps": sum(x[3] for x in rows),
                      "dp_records": sum(x[4] for x in rows)}


def prime_trial(n):
    return n > 2 and n % 2 == 1 and all(n % d for d in range(3, math.isqrt(n)+1, 2))


def qualify_medium(documents):
    certified = set()
    widths = set()
    tests = 0
    for doc in documents:
        ctx, target = context(doc)
        p, q = ctx.p, ctx.q
        ensure(p == 4*q-1 and p % 4 == 3 and ctx.a == 1 and ctx.b == 0 and int(doc["full_curve_order"]) == p+1,
               "Medium full-order certificate does not match the curve")
        if p not in certified:
            ensure(prime_trial(p) and prime_trial(q), "Medium subgroup or field composite")
            certified.add(p)
        widths.add(q.bit_length())
        for pp in (ctx.generator, target):
            x, y = pp
            ensure(0 <= x < p and 0 <= y < p and (y*y-x**3-x) % p == 0 and reference_mul(pp, q, p, 1) is None,
                   "Medium point failed exact prime-order check")
        P = ctx.generator
        for a, b in ((P, target), (P, P), (P, (P[0], -P[1] % p)), (None, P), (P, None)):
            ensure(projective_add(a, b, p, 1) == reference_sum(a, b, p, 1) == add(a, b, p, 1), "Mixed arithmetic disagrees")
            tests += 1
    ensure(widths == set(range(36, 41)) and len(certified) == 5, "Missing medium-width certifications")
    return tests


def cost(active):
    return FIXED + RATE*active/SECOND


def formats(scales, controls, packages, n):
    a, b, c, d = [], [], [], []
    baseline = fmean(x["wall_ns"]/SECOND for x in scales[1])
    for w in WORKERS:
        rows = scales[w]
        seconds = fmean(x["wall_ns"]/SECOND for x in rows)
        speedup = baseline/seconds
        a.append(dict(environment="local", workers=w, mean_seconds=seconds, speedup=speedup,
                      efficiency_percent=100*speedup/w, sample_sd_seconds=stdev(x["wall_ns"]/SECOND for x in rows),
                      fixed_transitions_per_run=rows[0]["steps"], runs=n))
    for mode in MODES:
        rows = controls[mode]
        active = fmean(x["active_ns"] for x in rows)
        b.append(dict(mode=mode, mean_seconds=fmean(x["wall_ns"]/SECOND for x in rows), worker_seconds=active/SECOND,
                      modeled_cost_usd=cost(active), peak_workers=max(x["peak_workers"] for x in rows),
                      mean_dp_records=fmean(x["dp_records"] for x in rows), rows=n))
    for key in CONFIGS:
        rows = packages[key]
        counts = Counter()
        for r in rows:
            counts.update(r["counts"])
        complete = sum(r["counts"]["solved"] == SIZE for r in rows)
        c.append(dict(configuration=key, mean_seconds=fmean(x["wall_ns"]/SECOND for x in rows),
                      sample_sd_seconds=stdev(x["wall_ns"]/SECOND for x in rows),
                      worker_seconds=fmean(x["active_ns"]/SECOND for x in rows),
                      peak_worker_rss_mib=max(x["rss_bytes"] for x in rows)/2**20, packs=n,
                      fully_solved_packs=complete, task_slots=n*SIZE, solved=counts["solved"], timeout=counts["timeout"],
                      work_limit=counts["work_limit"], uninformative=counts["uninformative"],
                      selection_failed=counts["selection_failed"]))
        hits = sum(x["active_ns"] <= LIMIT_NS for x in rows)
        complete_hits = sum(x["active_ns"] <= LIMIT_NS and x["counts"]["solved"] == SIZE for x in rows)
        d.append(dict(configuration=key, mean_cost_usd=fmean(cost(x["active_ns"]) for x in rows),
                      in_budget=hits, packs=n, in_budget_percent=100*hits/n,
                      fully_solved_in_budget=complete_hits, threshold_usd=0.022, aws_charged_usd=0))
    matrix = {"4.9": a, "4.10": b, "4.11": c, "4.12": d}
    output = {f"table-{key}.csv": csv_bytes(rows) for key, rows in matrix.items()}
    output["table-4.9.tex"] = latex_bytes(a, [str(w) for w in WORKERS], ("mean_seconds", "speedup", "efficiency_percent"),
                            (4, 3, 2), ("Локальні виконавці", "Час, с", "Прискорення", r"Ефективність, \%"))
    output["table-4.10.tex"] = latex_bytes(b, ("Статичний", r"Профіль $1\to2\to1$"),
                             ("mean_seconds", "worker_seconds", "modeled_cost_usd"), (4, 4, 6),
                             ("Режим", "Час, с", "Виконавець-с", "Розрахункова вартість, USD"))
    output["table-4.11.tex"] = latex_bytes(c, NAMES, ("mean_seconds", "sample_sd_seconds", "worker_seconds", "peak_worker_rss_mib"),
                             (4, 4, 4, 1), ("Конфігурація", r"\shortstack[r]{Оперативний\\час, с}", "$s_T$, с",
                             "Виконавець-с", r"\shortstack[r]{Найбільший\\RSS, MiB}"))
    output["table-4.12.tex"] = latex_bytes(d, NAMES, ("mean_cost_usd", "in_budget", "packs", "in_budget_percent"),
                             (6, 0, 0, 2), ("Конфігурація", r"\shortstack[r]{Середня вартість,\\USD}",
                             "У межах бюджету", "Усього", r"Частка, \%"))
    prelude = {
        "4.9": "% Локальний зріз за фіксованого обсягу роботи.\n",
        "4.10": "% Локальний парний профіль. USD за розрахунковою формулою.\n",
        "4.11": "% Локальний профіль 12–13 біт поля. Знаменники результатів у CSV.\n",
        "4.12": "% Локальні модельні витрати. Завершення 64 задач окремо в CSV.\n",
    }
    for key, comment in prelude.items():
        output[f"table-{key}.tex"] = comment.encode("utf-8") + output[f"table-{key}.tex"]
    return matrix, output


def reject(f):
    try:
        f()
    except ValueError:
        return
    raise ValueError("Invalid qualification fixture was accepted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=ROLES)
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    out = args.out
    run = json.loads((out/"run.json").read_bytes())
    binding = run["binding"]
    compared, src = build_inputs(args.source, args.role)
    repeats = ROLES[args.role][1]
    ensure(canonical_bytes(binding) == (out/"intent.json").read_bytes() and run["aws_calls"] == 0 and
           binding["role"] == args.role and binding["dataset_sha256"] == src and len(run["parts"]) == len(compared) and
           run["pairs"] == len(compared)*repeats, "Run intent or cohort differs")
    ensure(all(file_sha256(Path(__file__).with_name(name)) == sha for name, sha in binding["sources"].items()), "Source files differ")
    scales, controls, packages = defaultdict(list), defaultdict(list), defaultdict(list)
    results, answers, fixed_dp = [], {}, 0
    for i, pointer in enumerate(run["parts"]):
        part = f"part-{i:02}"
        src_path = out/f"input-{i:02}.json"
        ensure(pointer == json.loads((out/f"{part}.receipt.json").read_bytes()) and pointer["condition"] == i
               and pointer["binding_sha256"] == digest(binding) and pointer["repeats"] == repeats, "Part receipt differs")
        document = load_record(src_path, pointer["input_sha256"])
        ensure(document == compared[i] and len({d["context_id"] for d in document["documents"]}) == SIZE, "Frozen condition mismatch")
        records = json.loads(checked_bytes(out/f"{part}.json", pointer["part_sha256"]))
        ensure(len(records) == repeats, "Lost paired repeats")
        for repeat, paired in enumerate(records):
            seed = derive_seed(ROOT, args.role, i, repeat, "paired-work")
            ensure((paired["condition"], paired["repeat"], paired["seed"]) == (i, repeat, seed), "Pair identity differs")
            ref = paired["fixed_reference"]
            steps = binding["steps_per_segment"]
            validate_fixed(ref, document["documents"][seed % SIZE], seed, steps)
            result_sha = digest(ref)
            dp_count = sum(len(batch) for row in ref for batch in row[3])
            batch_count = sum(len(row[3]) for row in ref)
            fixed_dp += dp_count
            summary = {"condition": i, "repeat": repeat, "scale": {}, "control": {}, "packages": {}}
            ensure(set(paired["scale"]) == {str(w) for w in WORKERS} and set(paired["control"]) == set(MODES)
                   and set(paired["packages"]) == set(CONFIGS), "Missing paired treatment")
            for group, names, sink in (("scale", WORKERS, scales), ("control", MODES, controls)):
                for name in names:
                    raw = paired[group][str(name)]
                    profile = (name,) if group == "scale" else (2, 2, 2) if name == "static_2" else (1, 2, 1)
                    timing = audit_times(raw, profile)
                    ensure((raw["input_sha256"], raw["result_sha256"], raw["steps"], raw["dp_records"], raw["dp_batches"]) == (
                           pointer["input_sha256"], result_sha, SIZE*steps, dp_count, batch_count), "Fixed-work arm differs")
                    value = timing | {"steps": raw["steps"], "dp_records": dp_count}
                    sink[name].append(value)
                    summary[group][str(name)] = value
            for config in CONFIGS:
                metrics = verify_package(paired["packages"][config], config, document["documents"], pointer["input_sha256"],
                                         answers, binding["deadline_s"])
                packages[config].append(metrics)
                summary["packages"][config] = metrics
            results.append(summary)
        print(f"audited conditions {i+1}/{len(compared)}", flush=True)
    checks = {}
    if args.role == "qualification":
        fixture = load_record(out/"medium.json", run["medium_sha256"])
        checks["medium_curve_arithmetic_checks"] = qualify_medium(fixture["documents"])
        m = json.loads(checked_bytes(out/"medium-results.json", run["medium_results_sha256"]))
        checks["medium_results"] = {cfg: verify_package(m["rows"][cfg], cfg, fixture["documents"], run["medium_sha256"],
                                   {}, binding["deadline_s"], medium=True) for cfg in CONFIGS}
        first = compared[0]["documents"]
        timeout = verify_package(m["timeout_fixture"], "full", first, run["parts"][0]["input_sha256"], {}, 0)
        ensure(timeout["counts"]["timeout"] == SIZE and timeout["steps"] == 0, "Deadline fixture scheduled paid or mathematical work")
        checks["timeout_task_slots"] = SIZE
        reject(lambda: audit_times(m["timeout_fixture"], (2, 2, 2)))
        corrupt = m["timeout_fixture"] | {"result_sha256": "foreign"}
        reject(lambda: verify_package(corrupt, "full", first, run["parts"][0]["input_sha256"], {}, 0))
        ensure(fixed_dp > 0 and any(x["counts"]["solved"] for x in packages["full"]), "Missing successful controls or package answers")
        ensure(cost(LIMIT_NS) == 0.022 and cost(LIMIT_NS+SECOND) > 0.022, "Budget boundary formula differs")
        checks["negative_fixtures"] = 3
    tables, outputs = formats(scales, controls, packages, len(results))
    for name, data in outputs.items():
        atomic_write(out/name, data)
        ensure((out/name).read_bytes() == data, "Output readback differs")
    atomic_write(out/"metrics-readback.json", canonical_bytes(results))
    report = {"role": args.role, "qualification_pass": args.role == "qualification", "checks": checks,
              "run_sha256": file_sha256(out/"run.json"), "sources": binding["sources"], "pairs": len(results),
              "distinct_solved_targets": len(answers), "fixed_dp_records": fixed_dp,
              "tables": tables, "output_sha256": {name: file_sha256(out/name) for name in outputs},
              "metrics_sha256": file_sha256(out/"metrics-readback.json"), "aws_calls": 0}
    atomic_write(out/"verified.json", canonical_bytes(report))
    print(json.dumps({k: report[k] for k in ("role", "qualification_pass", "pairs", "distinct_solved_targets", "fixed_dp_records")}), flush=True)


if __name__ == "__main__":
    main()
