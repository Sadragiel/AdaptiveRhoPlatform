"""Verify local S8 probe completeness and mathematical outcomes."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys

repo = Path(sys.argv[1])
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
from verify_chapter4_local_series import reference_mul

root = Path(__file__).resolve().parent
condition = (root / "protocol/medium-inputs/condition-02.json").read_bytes()
forced_deadline = "--forced-deadline" in sys.argv
source_file = "forced-deadline-64-task-probe.json" if forced_deadline else "short-deadline-64-task-probe.json"
source = root / "local/medium-package-qualification" / source_file
raw = source.read_bytes()
proof = json.loads(raw)
by_context = {doc["context_id"]: doc for doc in json.loads(condition)["documents"]}
assert proof["input_sha256"] == "sha256:" + sha256(condition).hexdigest() and len(by_context) == 64
assert proof["scope"] == "local qualification" and proof["maximum_transitions_override"] == 12288
assert {case["configuration"] for case in proof["configurations"]} == {
    "baseline", "spectral", "arithmetic_walk", "static_dp", "adaptive_dp", "full",
}
verified = {}
for case in proof["configurations"]:
    variant = case["configuration"]
    assert case["deadline_seconds"] == (1 if forced_deadline else 8) and case["elapsed_ns"] > 0
    expected_workers = (1, 2, 1) if variant in ("adaptive_dp", "full") else (2, 2, 2)
    rows, counts = {}, Counter()
    for phase, width, workers in zip(case["phases"], (16, 32, 16), expected_workers, strict=True):
        assert phase["requested_parallelism"] == workers and len(phase["shards"]) == workers
        assert all(len(shard["tasks"]) == width // workers for shard in phase["shards"])
        for shard in phase["shards"]:
            assert shard["worker_elapsed_ns"] >= 0 and shard["worker_peak_rss_bytes"] > 0
            for result in shard["tasks"]:
                ctx = result["context_id"]
                assert ctx in by_context and ctx not in rows
                rows[ctx] = result
                status, scalar = result["status"], result["answer"]
                counts[status] += 1
                assert status in {"solved", "work_limit", "timeout", "uninformative", "selection_failed"}
                assert 0 <= result["dp_hits"] <= result["transitions"] <= 12288
                if variant in ("baseline", "spectral", "arithmetic_walk"):
                    assert result["transitions"] % 3 == 0 and result["dp_hits"] == 0
                assert result["selection_ns"] >= 0 and result["search_ns"] >= 0
                if status == "solved":
                    doc = by_context[ctx]
                    assert type(scalar) is int and 0 <= scalar < int(doc["subgroup_order"])
                    generator, target = tuple(tuple(int(doc[key][a]) for a in ("x", "y")) for key in ("generator", "target"))
                    assert reference_mul(generator, scalar, int(doc["modulus"]), 1) == target
                else:
                    assert scalar is None
                if result["transitions"]:
                    assert 0 <= result["candidate"] < 3 and result["policy_sha256"].startswith("sha256:")
    assert rows.keys() == by_context.keys() and dict(counts) == case["counts"]
    verified[variant] = dict(counts)
if forced_deadline:
    assert any(cases.get("timeout", 0) for cases in verified.values()), "Deadline behavior was not exercised"
else:
    assert any(any(result != "timeout" for result in cases) for cases in verified.values()), "No actual work was performed"
summary = {"state": "PASS", "scope": "offline feasibility only", "records": 384,
           "input_sha256": proof["input_sha256"], "model_sha256": proof["model_sha256"],
           "raw_sha256": "sha256:" + sha256(raw).hexdigest(), "counts": verified}
source.with_name("forced-deadline-readback.json" if forced_deadline else "independent-readback.json").write_text(
    json.dumps(summary, indent=2) + "\n", encoding="utf-8")
print(json.dumps(summary))
