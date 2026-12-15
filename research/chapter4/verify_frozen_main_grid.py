"""Verify pairing and complete task coverage before accepting a launch plan."""
from collections import Counter, defaultdict
import csv
from hashlib import sha256
import json
from pathlib import Path

root = Path(__file__).resolve().parent / "protocol"
pool = root / "medium-inputs"
planned = json.loads((pool / "manifest.json").read_bytes())
grid = root / "aws-frozen-input-grid.csv"
blocks = {
    "S6": {"workers-1", "workers-2"},
    "S7": {"static-2", "scheduled-1-2-1"},
    "S8": {"baseline", "spectral", "arithmetic-walk", "static-dp", "scheduled-dp", "full"},
}


def digest(path):
    return "sha256:" + sha256(path.read_bytes()).hexdigest()


assert len(planned["conditions"]) == 30
by_condition = {}
bits = set()
for condition in planned["conditions"]:
    n = condition["condition"]
    assert n not in by_condition
    case = pool / condition["file"]
    assert case.parent == pool and digest(case) == condition["sha256"]
    objects = json.loads(case.read_bytes())["documents"]
    assert len(objects) == 64 and len({obj["context_id"] for obj in objects}) == 64
    assert all("validation_scalar" not in obj and obj["split"] == "test" for obj in objects)
    bits.update(int(doc["subgroup_order"]).bit_length() for doc in objects)
    assert len(condition["pair_seeds"]) == 10 and len(set(condition["pair_seeds"])) == 10
    by_condition[n] = condition
assert set(by_condition) == set(range(30)) and bits == set(range(36, 41))

paired = defaultdict(list)
counts = Counter()
task_slots = 0
with grid.open(encoding="utf-8", newline="") as f:
    for row in csv.DictReader(f):
        condition, repeat = int(row["condition"]), int(row["repeat"])
        assert 0 <= repeat < 10
        block = row["block"]
        inputs = by_condition[condition]
        assert row["source_input_id"] == inputs["file"] and row["input_sha256"] == inputs["sha256"]
        assert row["paired_seed"] == inputs["pair_seeds"][repeat]
        if block == "S8":
            assert int(row["expected_task_slots"]) == 64
            task_slots += 64
        paired[(block, condition, repeat)].append((int(row["within_pair_order"]), row["treatment"]))
        counts[block] += 1
assert counts == {"S6": 600, "S7": 600, "S8": 1800} and task_slots == 115_200
assert len(paired) == 3 * 30 * 10
for (block, _, _), variants in paired.items():
    assert {treatment for _, treatment in variants} == blocks[block]
    assert sorted(order for order, _ in variants) == list(range(1, len(variants) + 1))
receipt = {"status": "PASS", "grid_sha256": digest(grid), "input_manifest_sha256": digest(pool / "manifest.json"),
           "counts": counts, "paired_groups": len(paired), "package_task_slots": task_slots, "subgroup_bits": sorted(bits)}
(root / "full-series-frozen-grid-readback.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
print(json.dumps(receipt))
