"""Offline mathematics and fixed-work shards for Tables 4.9–4.12."""
from __future__ import annotations

from collections import Counter
import ctypes
from ctypes import wintypes
from functools import partial
import hashlib
import math
import os
import random
import time

import numpy as np
import onnxruntime as ort

from adaptive_rho.selection.selector import tensors
from adaptive_rho.spectral.evaluator import CurveContext, add, multiply, sampled_evaluate, shared_sample, tag
from adaptive_rho.spectral.pipeline import canonical_bytes, derive_seed
from chapter4_full_transition import prime64
from chapter4_walk_detectors import affine_advance, canonicalize, checked_answer, make_start, resolve

ROOT = 2026120704912
CONFIGS = ("baseline", "spectral", "arithmetic_walk", "static_dp", "adaptive_dp", "full")
MODES = ("static_2", "scheduled_1_2_1")
SIZE = 64
R = 8
POOL = 3
RESTARTS = 4
DP_BATCH = 16
SEGMENT_LIMIT = 65536
MODEL = None
BARRIERS = None


def digest(data):
    return "sha256:" + hashlib.sha256(canonical_bytes(data)).hexdigest()


def finite_point(ctx, seed, label):
    """For y²=x³+x, p≡3 (mod 4), h=4 and exact #E=p+1."""
    for trial in range(1000):
        x = derive_seed(ROOT, seed, label, trial) % ctx.p
        y2 = (x**3+x) % ctx.p
        y = pow(y2, (ctx.p+1)//4, ctx.p)
        if y*y % ctx.p == y2:
            point = multiply((x, y), 4, ctx.p, 1)
            if point is not None:
                return {"x": str(point[0]), "y": str(point[1])}
    raise ValueError("Medium subgroup point search exhausted")


def certified_medium():
    fields = []
    for bits in range(36, 41):
        q0 = (1 << (bits-1)) + 2*(derive_seed(ROOT, "medium-order", bits) % (1 << (bits-3))) + 1
        q = next(q for q in range(q0, q0+100000, 2) if prime64(q) and prime64(4*q-1))
        p = 4*q-1
        fields.append(CurveContext(f"local-medium-{bits}", p, 1, 0, q, None))
    docs = []
    for slot in range(SIZE):
        src = fields[slot % len(fields)]
        identifier = f"{src.context_id}-{slot:02}"
        docs.append({"context_id": identifier, "modulus": str(src.p), "subgroup_order": str(src.q), "a": "1", "b": "0",
                     "field_bits": src.p.bit_length(), "full_curve_order": str(src.p+1), "cofactor": "4", "split": "test",
                     "model_mode": "weierstrass", "generator": finite_point(src, identifier, "P"),
                     "target": finite_point(src, identifier, "Q")})
    return docs


def context(doc):
    return CurveContext.from_document(doc), (int(doc["target"]["x"]), int(doc["target"]["y"]))


def public_table(ctx, target, ordinal):
    rng = random.Random(derive_seed(ROOT, ctx.context_id, "candidate", ordinal))
    table, seen = [], set()
    for _ in range(1024):
        a, b = rng.randrange(ctx.q), rng.randrange(ctx.q)
        point = add(multiply(ctx.generator, a, ctx.p, ctx.a), multiply(target, b, ctx.p, ctx.a), ctx.p, ctx.a)
        if point is None or point[0] in seen:
            continue
        table.append((point, a, b))
        seen.add(point[0])
        if len(table) == R:
            a0, b0 = table[0][1:]
            if all((a*b0-a0*b) % ctx.q == 0 for _, a, b in table[1:]):
                raise ValueError("Degenerate coefficient rank")
            return tuple(table)
    raise ValueError("Candidate pool exhausted")


def projective_add(p, delta, mod, curve_a):
    """Mixed-Jacobian arithmetic, including final affine coordinates for tagging."""
    if p is None or delta is None:
        return delta if p is None else p
    x, y = p
    u, v = delta
    h, t = (u-x) % mod, (v-y) % mod
    if h == 0:
        if t or not y:
            return None
        z = 2*y % mod
        m = (3*x*x+curve_a) % mod
        s = 4*x*y*y % mod
        xx = (m*m-2*s) % mod
        yy = (m*(s-xx)-8*y**4) % mod
    else:
        hh = h*h % mod
        hhh = h*hh % mod
        u1 = x*hh % mod
        xx = (t*t-hhh-2*u1) % mod
        yy = (t*(u1-xx)-y*hhh) % mod
        z = h
    inv = pow(z, -1, mod)
    return xx*inv**2 % mod, yy*inv**3 % mod


def walk_advance(ctx, table, modified):
    if not modified:
        return affine_advance(ctx, table, False, False)

    def advance(s):
        point, a, b, _ = s
        j = tag(point, R)
        delta, da, db = table[j]
        new = projective_add(point, delta, ctx.p, ctx.a)
        return canonicalize((new, (a+da) % ctx.q, (b+db) % ctx.q, j), ctx.p, ctx.q)

    return advance


def dp(point, bits):
    if point is None:
        return False
    x = point[0]
    return hashlib.sha256(x.to_bytes(max(1, (x.bit_length()+7)//8), "big")).digest()[0] >> (8-bits) == 0


def candidate_doc(table, ordinal):
    return {"r": R, "family": "random", "candidate_id": str(ordinal),
            "steps": [dict(x=str(x), y=str(y), alpha=str(a), beta=str(b)) for (x, y), a, b in table]}


def build_selection(ctx, target, doc, config, medium):
    pool = [public_table(ctx, target, i) for i in range(POOL)]
    if config == "baseline":
        selected = derive_seed(ROOT, ctx.context_id, "random-choice") % len(pool)
        return pool[selected], selected, "random"
    eligible = list(range(len(pool)))
    if config == "full":
        if medium:
            # The accepted model is qualified on small fields. In the separate
            # medium qualification only, all candidates reach measured probes.
            neural = np.zeros(len(pool))
        else:
            records = [candidate_doc(t, i) for i, t in enumerate(pool)]
            data, mask, features = tensors(doc, records)
            neural = MODEL.run(["score"], {"steps": np.ascontiguousarray(data[:, :32]),
                        "mask": np.ascontiguousarray(mask[:, :32]), "context": features})[0]
            if neural.shape != (len(pool),) or not np.isfinite(neural).all():
                raise ValueError("Frozen scorer output differs")
        boundary = sorted(neural, reverse=True)[1]
        eligible = [i for i in eligible if neural[i] >= boundary-1e-6]
    values = []
    for sample_count in (48, 96):
        plans = [shared_sample(ctx, R, sample_count, derive_seed(ROOT, ctx.context_id, "sampled-choice"))]
        values = [(i, sampled_evaluate(ctx, [t[0] for t in pool[i]], R, plans, 1e-10)) for i in eligible]
        values = [(i, score) for i, score in values if score["status"] == "ok"]
        if values:
            break
    scores = []
    for i, score in values:
        gap = score["sampled_spectral_gap_mean"]
        value = gap
        if config == "full":
            est = score["repeat_estimates"][0]
            start = make_start(ctx, target, random.Random(derive_seed(ROOT, ctx.context_id, "behavior-probe")))
            advance = walk_advance(ctx, pool[i], True)
            seen = set()
            for _ in range(16):
                if start[0] in seen:
                    break
                seen.add(start[0])
                start = advance(start)
            value = (0.45*gap+0.10*est["normalized_row_entropy"]
                     -0.15*sum(est[f"short_return_probability_{j}"] for j in (1, 2, 3))+0.10*len(seen)/16)
        scores.append((value, -i))
    if not scores:
        return None, None, "selection_failed"
    chosen = -max(scores)[1]
    return pool[chosen], chosen, ("multi" if config == "full" else "sampled", sample_count)


def floyd(start, advance, q, limit, deadline):
    a = b = start
    for i in range(1, limit//3+1):
        if time.perf_counter_ns() >= deadline:
            return "timeout", None, 3*(i-1), 0
        a, b = advance(a), advance(advance(b))
        if a[0] == b[0]:
            answer = resolve(a, b, q)
            return ("solved", answer, 3*i, 0) if answer is not None else ("uninformative", None, 3*i, 0)
    return "work_limit", None, limit//3*3, 0


def dp_search(starts, advance, q, per_segment, deadline, bits):
    store, pending = {}, []
    steps = messages = 0

    def flush():
        for walk_id, state in pending:
            previous = store.get(state[0])
            if previous is None:
                store[state[0]] = (walk_id, state)
            elif previous[0] != walk_id:
                answer = resolve(previous[1], state, q)
                if answer is not None:
                    pending.clear()
                    return answer
        pending.clear()
        return None

    for walk_id, state in enumerate(starts):
        for _ in range(per_segment):
            if time.perf_counter_ns() >= deadline:
                return "timeout", None, steps, messages
            state = advance(state)
            steps += 1
            if dp(state[0], bits):
                pending.append((walk_id, state))
                messages += 1
                # A hit closes this segment. This small batch is delivered at
                # the phase limit or immediately when it fills.
                if len(pending) == DP_BATCH:
                    answer = flush()
                    if answer is not None:
                        return "solved", answer, steps, messages
                break
    answer = flush()
    return ("solved", answer, steps, messages) if answer is not None else ("work_limit", None, steps, messages)


class _Memory(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in ("peak", "current", "pool_peak", "pool", "nonpeak", "nonpool", "page", "page_peak")]


def rss_bytes():
    if os.name != "nt":
        with open("/proc/self/statm", encoding="ascii") as stream:
            return int(stream.read().split()[1])*os.sysconf("SC_PAGE_SIZE")
    stats = _Memory()
    stats.size = ctypes.sizeof(stats)
    # GetCurrentProcess returns the pseudo handle (HANDLE)-1.
    if not ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(stats), stats.size):
        raise OSError("Cannot obtain current worker working set")
    return int(stats.current)


def package_task(doc, config, seed, deadline, medium=False):
    started = time.perf_counter_ns()
    ctx, target = context(doc)
    if started >= deadline:
        return [ctx.context_id, "timeout", None, 0, 0, None, None, rss_bytes(), 0, 0]
    table, ordinal, trace = build_selection(ctx, target, doc, config, medium)
    selected = time.perf_counter_ns()
    peak = rss_bytes()
    if table is None:
        return [ctx.context_id, "selection_failed", None, 0, 0, None, None, peak, selected-started, 0]
    modified = CONFIGS.index(config) >= 2
    advance = walk_advance(ctx, table, modified)
    rng = random.Random(derive_seed(ROOT, ctx.context_id, seed, "paired-search"))
    uses_dp = CONFIGS.index(config) >= 3
    starts = [make_start(ctx, target, rng) for _ in range(24 if uses_dp else RESTARTS)]
    if modified:
        starts = [canonicalize(s, ctx.p, ctx.q) for s in starts]
    horizon = 192 if medium else min(SEGMENT_LIMIT, 9*math.ceil(math.sqrt(ctx.q)))
    solved = None
    points = work = 0
    status = "work_limit"
    if uses_dp:
        status, solved, work, points = dp_search(starts, advance, ctx.q, horizon, deadline, 8 if medium else 3)
    else:
        for start in starts:
            status, solved, steps, _ = floyd(start, advance, ctx.q, horizon, deadline)
            work += steps
            if status in ("solved", "timeout"):
                break
    if solved is not None:
        checked_answer(ctx, target, solved)
    stopped = time.perf_counter_ns()
    return [ctx.context_id, status, solved, work, points, ordinal, digest((trace, table)), max(peak, rss_bytes()),
            selected-started, stopped-selected]


def shard_packages(documents, config, seed, deadline, medium):
    return [package_task(doc, config, seed, deadline, medium) for doc in documents]


def fixed_work(doc, slots, seed, steps):
    ctx, target = context(doc)
    table = public_table(ctx, target, 0)
    advance = walk_advance(ctx, table, False)
    rows = []
    for slot in slots:
        rng = random.Random(derive_seed(ROOT, ctx.context_id, seed, slot, "fixed-segment"))
        state = make_start(ctx, target, rng)
        batches, active = [], []
        for step in range(1, steps+1):
            state = advance(state)
            if dp(state[0], 8):
                active.append((step, *state))
                if len(active) == DP_BATCH:
                    batches.append(active)
                    active = []
        if active:
            batches.append(active)
        rows.append([slot, steps, state, batches])
    return rows


def initialize(model_path, barriers):
    global MODEL, BARRIERS
    runtime = ort.SessionOptions()
    runtime.intra_op_num_threads = runtime.inter_op_num_threads = 1
    MODEL = ort.InferenceSession(str(model_path), runtime, providers=["CPUExecutionProvider"])
    BARRIERS = barriers
    BARRIERS[8].wait(timeout=60)


def warm():
    return os.getpid()


def timed_shard(operation, workers, args):
    started = time.perf_counter_ns()
    BARRIERS[workers].wait(timeout=60)
    result = (fixed_work if operation == "fixed" else shard_packages)(*args)
    ended = time.perf_counter_ns()
    return {"pid": os.getpid(), "started_ns": started, "ended_ns": ended, "rows": result}
