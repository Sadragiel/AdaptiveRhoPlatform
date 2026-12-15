"""Bounded, network-free worker computation for the two frozen stage-A contexts."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import random
import re
import signal
import sys
import time

from adaptive_rho.pilot.medium_validation import (
    MAX_OBJECT_BYTES, PROFILE, checked_json, context_hash, validate_context, validate_increments,
)
from adaptive_rho.spectral.pipeline import derive_seed
from chapter4_local_workload import ROOT, context, dp, floyd, public_table, rss_bytes, walk_advance
from chapter4_walk_detectors import checked_answer, make_start
from qualify_medium_calibration import EXPECTED, PLANNED


FIXED_TRANSITIONS = 1 << 18
DISTINGUISHED_BITS = 8
SEARCH_RESTARTS = 4
MAX_TASK_SECONDS = 240
CAMPAIGN_ID = re.compile(r"v2-medium-a-[a-z0-9][a-z0-9-]{0,80}")


def load_context(path: Path, unit_id: str) -> dict:
    if unit_id not in PLANNED:
        raise ValueError("unit is not in the reviewed stage-A cohort")
    with path.open("rb") as stream:
        cohort = checked_json(stream.read(MAX_OBJECT_BYTES + 1), EXPECTED)
    matches = [row for row in cohort["documents"] if row["context_id"] == unit_id]
    if len(matches) != 1:
        raise ValueError("stage-A unit does not resolve uniquely")
    return matches[0]


def run_unit(document: dict, campaign_id: str, deadline_ns: int) -> dict:
    if not CAMPAIGN_ID.fullmatch(campaign_id) or document["context_id"] not in PLANNED:
        raise ValueError("unreviewed stage-A identity")
    if not 0 < deadline_ns - time.perf_counter_ns() <= MAX_TASK_SECONDS * 1_000_000_000:
        raise ValueError("invalid stage-A deadline")

    started = time.perf_counter_ns()
    accepted = validate_context(document)
    group, target = context(document)
    table = public_table(group, target, 0)
    increments = [{"alpha": str(a), "beta": str(b), "x": str(x), "y": str(y)} for (x, y), a, b in table]
    validate_increments(accepted, increments)
    work_cap = 8 * (math.isqrt(group.q - 1) + 1)
    configuration = {
        "root_seed": ROOT, "context_sha256": accepted.sha256, "increments": increments,
        "fixed_transitions": FIXED_TRANSITIONS, "distinguished_bits": DISTINGUISHED_BITS,
        "total_transition_limit": work_cap, "search_restarts": SEARCH_RESTARTS,
        "walk": "affine-baseline", "detector": "floyd",
    }
    provenance = {
        "schema_version": PROFILE, "campaign_id": campaign_id, "unit_id": accepted.context_id,
        "context_id": accepted.context_id, "manifest_sha256": EXPECTED,
        "context_sha256": accepted.sha256, "configuration_sha256": context_hash(configuration),
    }
    advance = walk_advance(group, table, False)
    state = make_start(group, target, random.Random(derive_seed(ROOT, group.context_id, "stage-a-fixed")))
    fixed_start = time.perf_counter_ns()
    transitions = distinguished = 0
    for _ in range(FIXED_TRANSITIONS):
        if time.perf_counter_ns() >= deadline_ns:
            break
        state = advance(state)
        transitions += 1
        distinguished += dp(state[0], DISTINGUISHED_BITS)
    fixed_end = time.perf_counter_ns()
    throughput_status = "throughput_complete" if transitions == FIXED_TRANSITIONS else "timeout"
    throughput = {**provenance, "status": throughput_status, "transitions": transitions, "discrete_log": None}

    search = None
    if throughput_status == "throughput_complete":
        per_restart = (work_cap - FIXED_TRANSITIONS) // SEARCH_RESTARTS
        search_transitions = 0
        for restart in range(SEARCH_RESTARTS):
            rng = random.Random(derive_seed(ROOT, group.context_id, "stage-a-search", restart))
            status, scalar, steps, _ = floyd(make_start(group, target, rng), advance, group.q, per_restart, deadline_ns)
            search_transitions += steps
            if status in ("solved", "timeout"):
                break
        if scalar is not None:
            checked_answer(group, target, scalar)
        search = {**provenance, "status": status, "transitions": search_transitions,
                  "discrete_log": str(scalar) if scalar is not None else None}

    return {
        "configuration": configuration, "throughput": throughput, "search": search,
        "metrics": {"setup_ns": fixed_start - started, "throughput_ns": fixed_end - fixed_start,
                    "search_and_finalize_ns": time.perf_counter_ns() - fixed_end,
                    "fixed_distinguished_points": distinguished, "rss_bytes_at_finish": rss_bytes()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cohort", type=Path)
    parser.add_argument("campaign_id")
    parser.add_argument("unit_id", choices=PLANNED)
    parser.add_argument("deadline_epoch_seconds", type=int)
    args = parser.parse_args()

    # The admitted absolute deadline includes image pull. Use monotonic time for computation.
    remaining_ns = args.deadline_epoch_seconds * 1_000_000_000 - time.time_ns()
    deadline_ns = time.perf_counter_ns() + remaining_ns

    def terminate(_signum, _frame):
        raise InterruptedError("stage-A task was stopped")

    signal.signal(signal.SIGTERM, terminate)
    try:
        result = run_unit(load_context(args.cohort, args.unit_id), args.campaign_id, deadline_ns)
    except InterruptedError:
        print("MEDIUM_CALIBRATION_STOPPED", file=sys.stderr)
        return 143
    print(json.dumps(result, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
