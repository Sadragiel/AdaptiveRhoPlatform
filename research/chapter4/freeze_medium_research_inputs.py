"""Freeze medium-group paired inputs and qualify the fixed-work reference offline."""
from __future__ import annotations

import csv
import hashlib
import json
import math
from pathlib import Path
import random
import sys

ROOT = Path(__file__).parent
repo = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
from adaptive_rho.spectral.pipeline import canonical_bytes
from chapter4_local_workload import certified_medium, context, digest, finite_point, fixed_work
from verify_chapter4_local_series import prime_trial, reference_mul

VERSION = "chapter4-aws-medium-paired.1"
WIDTH = 64
REPEATS = 10
TARGET = ROOT / "protocol/medium-inputs"
TARGET.mkdir(parents=True, exist_ok=True)


def write_checked(path, data):
    if path.exists():
        assert path.read_bytes() == data, f"Frozen input mismatch: {path}"
    else:
        with path.open("xb") as file:
            file.write(data)


def seed(parts):
    return int.from_bytes(hashlib.sha256(canonical_bytes(parts)).digest(), "big")


# Reuse the five certified curve/field specifications with independently generated public points.
curves = {}
for old in certified_medium():
    q = int(old["subgroup_order"])
    curves.setdefault(q.bit_length(), old)
assert set(curves) == set(range(36, 41))
pool = []
old_points = {(doc["modulus"], doc["target"]["x"], doc["target"]["y"]) for doc in certified_medium()}
points = set()
for bits, curve in sorted(curves.items()):
    group, _ = context(curve)
    q, p = group.q, group.p
    assert p == 4 * q - 1 and p % 4 == 3 and prime_trial(p) and prime_trial(q)
    for index in range(100):
        identity = f"aws-medium-{bits}-{index:03}"
        doc = dict(curve, context_id=identity)
        generator = finite_point(group, VERSION, identity + "/P")
        target = finite_point(group, VERSION, identity + "/Q")
        assert generator != target
        for point in (generator, target):
            x, y = int(point["x"]), int(point["y"])
            assert 0 <= x < p and 0 <= y < p and (y * y - x ** 3 - x) % p == 0
            assert reference_mul((x, y), q, p, 1) is None
        point_id = (str(p), target["x"], target["y"])
        assert point_id not in points and point_id not in old_points
        points.add(point_id)
        pool.append(doc | {"generator": generator, "target": target})
assert len(pool) == 500 and len({doc["context_id"] for doc in pool}) == 500
pool_hash = digest(pool)
write_checked(TARGET / "public-cohort.json", canonical_bytes({"schema": VERSION, "documents": pool}))
conditions = []
for condition in range(30):
    band = condition % 3
    universe = pool[500*band//3:500*(band+1)//3]
    chooser = random.Random(seed([VERSION, pool_hash, condition, "condition"]))
    documents = chooser.sample(universe, WIDTH)
    assert len({doc["context_id"] for doc in documents}) == WIDTH
    manifest = {"schema": VERSION, "condition": condition, "load_band": ["lower", "middle", "upper"][band],
                "documents": documents}
    name = f"condition-{condition:02d}.json"
    write_checked(TARGET / name, canonical_bytes(manifest))
    conditions.append({"condition": condition, "file": name, "sha256": digest(manifest),
                       "load_band": manifest["load_band"],
                       "pair_seeds": [str(seed([VERSION, pool_hash, condition, repeat, "paired-work"]))
                                      for repeat in range(REPEATS)]})

# Gate only the local mathematical equivalence used by the AWS scaling/control adapter.
qualification = []
for previous in (36, 40):
    # The qualification fixture uses the already validated public contexts, outside the new corpus.
    doc = next(doc for doc in certified_medium() if int(doc["subgroup_order"]).bit_length() == previous)
    paired = seed([VERSION, doc["context_id"], "fixed-work-parity"])
    serial = fixed_work(doc, range(WIDTH), paired, 192)
    two_shards = sorted(fixed_work(doc, range(0, WIDTH, 2), paired, 192)
                        + fixed_work(doc, range(1, WIDTH, 2), paired, 192))
    phases = [(0, 16, 1), (16, 48, 2), (48, 64, 1)]
    scheduled = sorted(row for begin, end, workers in phases for worker in range(workers)
                       for row in fixed_work(doc, range(begin + worker, end, workers), paired, 192))
    assert serial == two_shards == scheduled and len(serial) == WIDTH
    qualification.append({"subgroup_bits": previous, "segments": WIDTH, "steps_per_segment": 192,
                          "fixed_transitions": WIDTH * 192, "fixed_result_sha256": digest(serial),
                          "hardware_timing": False})

rows_source = ROOT / "protocol/aws-required-run-grid.csv"
with rows_source.open(encoding="utf-8", newline="") as stream:
    rows = list(csv.DictReader(stream))
assert len(rows) == 3000
for row in rows:
    condition = conditions[int(row["condition"])]
    row["source_input_id"] = condition["file"]
    row["input_sha256"] = condition["sha256"]
    row["paired_seed"] = condition["pair_seeds"][int(row["repeat"])]
    row["state"] = "inputs_frozen_pending_cloud_qualification"
with (ROOT / "protocol/aws-frozen-input-grid.csv").open("w", encoding="utf-8", newline="") as stream:
    writer = csv.DictWriter(stream, rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
manifest = {"protocol": VERSION, "cohort_sha256": pool_hash, "unique_public_contexts": len(pool),
            "subgroup_bits": sorted(curves), "conditions": conditions, "rows": len(rows),
            "tasks_per_package": WIDTH, "repeats": REPEATS, "qualification": qualification,
            "scope": "input_and_arithmetic_qualification_only",
            "pending": ["AWS task and model qualification", "Review upper work limits for medium-scale packages"]}
write_checked(TARGET / "manifest.json", canonical_bytes(manifest))
print(json.dumps({"contexts": len(pool), "conditions": len(conditions), "rows": len(rows),
                  "qualification": qualification, "manifest_sha256": digest(manifest)}))
