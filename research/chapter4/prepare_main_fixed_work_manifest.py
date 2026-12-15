"""Bind S6–S8 cells to the frozen contexts, treatments, seeds and model."""
from collections import Counter
import csv
from hashlib import sha256
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent / "protocol"
GRID = ROOT / "aws-frozen-input-grid.csv"
EXPECTED_GRID = "sha256:d042efeb1bf5ad6bd7c1dd6df925598bdc70c857776e5938fb3c6f092f9bcb27"
EXPECTED_MODEL = "sha256:70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65"
S8_LANE_TREATMENT = {"baseline": "baseline", "spectral": "spectral", "arithmetic-walk": "arithmetic_walk",
                     "static-dp": "static_dp", "scheduled-dp": "adaptive_dp", "full": "full"}


def digest(data):
    return "sha256:" + sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def write_manifest(name, values):
    destination = ROOT / name
    manifest = b"".join(encode(row) for row in values)
    if destination.exists():
        if destination.read_bytes() != manifest:
            raise ValueError(f"Existing manifest differs: {name}")
    else:
        with destination.open("xb") as file:
            file.write(manifest)
    return digest(manifest)


def main(model):
    if digest(GRID.read_bytes()) != EXPECTED_GRID:
        raise ValueError("Frozen grid changed")
    if digest(model.read_bytes()) != EXPECTED_MODEL:
        raise ValueError("Accepted model bytes changed")
    with GRID.open(newline="", encoding="utf-8") as file:
        grid = list(csv.DictReader(file))
    if Counter(row["block"] for row in grid) != {"S6": 600, "S7": 600, "S8": 1800}:
        raise ValueError("Frozen block counts changed")
    conditions = {}
    outputs = []
    pairs = {}
    packages = []
    package_groups = {}
    for row in grid:
        condition, repeat = int(row["condition"]), int(row["repeat"])
        if condition not in conditions:
            file = f"condition-{condition:02d}.json"
            raw = (ROOT / "medium-inputs" / file).read_bytes()
            conditions[condition] = (file, digest(raw), json.loads(raw)["documents"])
        file, condition_sha, docs = conditions[condition]
        if len(docs) != 64 or file != row["source_input_id"] or condition_sha != row["input_sha256"]:
            raise ValueError("Condition content mismatch")
        seed = row["paired_seed"]
        if row["block"] == "S8":
            if row["expected_task_slots"] != "64" or row["treatment"] not in S8_LANE_TREATMENT:
                raise ValueError("Frozen package slot or treatment mismatch")
            ordered = [doc["context_id"] for doc in docs]
            if len(set(ordered)) != 64 or any(doc["split"] != "test" or "validation_scalar" in doc
                    or not 36 <= int(doc["subgroup_order"]).bit_length() <= 40 for doc in docs):
                raise ValueError("Package contains a repeated or out-of-scope context")
            roster = S8_LANE_TREATMENT[row["treatment"]]
            package = {"condition": condition, "repeat": repeat, "seed": seed, "input_file": file,
                       "input_sha256": condition_sha, "deadline_seconds": 600,
                       "model_sha256": EXPECTED_MODEL, "context_inventory_sha256": digest(encode(ordered))}
            binding = digest(encode(package))
            if package_groups.setdefault((condition, repeat), binding) != binding:
                raise ValueError("Package treatment changed its paired inputs")
            packages.append(package | {"treatment": row["treatment"], "worker_treatment": roster,
                                       "position": int(row["within_pair_order"]), "expected_task_slots": 64,
                                       "paired_binding": binding})
            continue
        selected = int(seed) % len(docs)
        ctx = docs[selected]
        bits = int(ctx["subgroup_order"]).bit_length()
        if not 36 <= bits <= 40 or ctx["split"] != "test" or "validation_scalar" in ctx:
            raise ValueError("Frozen fixed-work context outside the reviewed cohort")
        treatment = row["treatment"]
        counts = {"workers-1": [1], "workers-2": [2], "static-2": [2, 2, 2], "scheduled-1-2-1": [1, 2, 1]}
        common = {"schema": "chapter4-cloud-fixed-work-shard.1", "condition": condition,
                  "repeat": repeat, "input_sha256": condition_sha, "seed": seed, "context": ctx}
        raw = encode(common | {"treatment": treatment})
        if len(raw) > 32768:
            raise ValueError("Fixed work payload exceeds the runtime byte bound")
        pair = (row["block"], condition, repeat)
        binding = digest(encode(common))
        if pairs.setdefault(pair, binding) != binding:
            raise ValueError("A treatment changed its paired work input")
        outputs.append({"block": row["block"], "condition": condition, "repeat": repeat,
                        "position": int(row["within_pair_order"]), "treatment": treatment,
                        "artifact_sha256": digest(raw), "context_id": ctx["context_id"],
                        "context_index": selected, "subgroup_bits": bits, "paired_binding": binding,
                        "worker_counts": counts[treatment], "transitions": 12288})
    if len(pairs) != 600 or len(outputs) != 1200 or len({r["artifact_sha256"] for r in outputs}) != 1200:
        raise ValueError("Fixed-work launch matrix is missing a unique treatment")
    for block in ("S6", "S7"):
        if {r["subgroup_bits"] for r in outputs if r["block"] == block} != set(range(36, 41)):
            raise ValueError("A required subgroup size is missing")
    if (len(packages) != 1800 or len(package_groups) != 300
        or len({(row["paired_binding"], row["treatment"]) for row in packages}) != 1800):
        raise ValueError("Package launch matrix is missing or repeating a treatment")
    fixed_hash = write_manifest("main-fixed-work-payload-manifest.jsonl", outputs)
    package_hash = write_manifest("main-package-input-manifest.jsonl", packages)
    print(json.dumps({"fixedWorkRows": len(outputs), "pairedCells": len(pairs),
                      "fixedManifestSha256": fixed_hash, "packageRows": len(packages),
                      "packageSlots": sum(row["expected_task_slots"] for row in packages),
                      "packageManifestSha256": package_hash, "cloudStarts": 0}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
