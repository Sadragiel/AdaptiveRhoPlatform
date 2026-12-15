"""Bounded fixed-work shard for the Chapter 4 cloud qualification adapter."""
from __future__ import annotations

import json
from pathlib import Path
import re
import sys
import time

from adaptive_rho.spectral.pipeline import canonical_bytes
from chapter4_local_workload import context, digest, fixed_work, rss_bytes

SCHEMA = "chapter4-cloud-fixed-work-shard.1"
PATTERNS = {
    "workers-1": ((64, 1),),
    "workers-2": ((64, 2),),
    "static-2": ((16, 2), (32, 2), (16, 2)),
    "scheduled-1-2-1": ((16, 1), (32, 2), (16, 1)),
}


def slots_for(treatment, phase, lane):
    if treatment not in PATTERNS or type(phase) is not int or type(lane) is not int:
        raise ValueError("Unknown fixed-work assignment")
    pattern = PATTERNS[treatment]
    if not 0 <= phase < len(pattern):
        raise ValueError("Invalid phase")
    width, workers = pattern[phase]
    if not 0 <= lane < workers:
        raise ValueError("Invalid executor lane")
    offset = sum(amount for amount, _ in pattern[:phase])
    return list(range(offset + lane, offset + width, workers))


def run(payload, phase, lane):
    if (not isinstance(payload, dict) or payload.keys() != {"schema", "condition", "repeat", "treatment",
            "input_sha256", "seed", "context"} or payload["schema"] != SCHEMA):
        raise ValueError("Unknown payload contract")
    if (type(payload["condition"]) is not int or not 0 <= payload["condition"] < 30
            or type(payload["repeat"]) is not int or not 0 <= payload["repeat"] < 10
            or not re.fullmatch(r"[0-9]{1,78}", payload["seed"])
            or int(payload["seed"]) >= 2**256
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", payload["input_sha256"])):
        raise ValueError("Unbound fixed-work input")
    doc = payload["context"]
    ctx, _ = context(doc)
    if not (36 <= ctx.q.bit_length() <= 40 and ctx.p == 4 * ctx.q - 1 and ctx.a == 1 and ctx.b == 0
            and doc["split"] == "test" and "validation_scalar" not in doc):
        raise ValueError("Unreviewed medium fixed-work context")
    slots = slots_for(payload["treatment"], phase, lane)
    started = time.perf_counter_ns()
    rows = fixed_work(doc, slots, int(payload["seed"]), 192)
    elapsed = time.perf_counter_ns() - started
    if [row[0] for row in rows] != slots or any(row[1] != 192 for row in rows) or elapsed <= 0:
        raise RuntimeError("Fixed-work result inventory differs")
    return {"schema": SCHEMA, "input_payload_sha256": digest(payload), "context_id": doc["context_id"],
            "paired_seed": payload["seed"], "phase": phase, "lane": lane,
            "work_duration_ns": elapsed, "rss_at_finish_bytes": rss_bytes(),
            "rows": rows, "rows_sha256": digest(rows)}


def main():
    if len(sys.argv) != 4:
        raise SystemExit("Expected input path, phase and executor lane")
    data = Path(sys.argv[1]).read_bytes()
    if not 1 <= len(data) <= 32768:
        raise ValueError("Fixed-work payload size outside bound")
    print(canonical_bytes(run(json.loads(data), int(sys.argv[2]), int(sys.argv[3]))).decode())


if __name__ == "__main__":
    main()
