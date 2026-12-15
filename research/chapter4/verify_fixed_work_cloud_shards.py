"""Check the scientific shard contract on the exact existing container image."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).parent
REPO = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(REPO / "scripts"), str(REPO / "python")]
from adaptive_rho.spectral.pipeline import canonical_bytes
from chapter4_local_workload import digest
from fixed_work_shard import PATTERNS, SCHEMA, run, slots_for
from verify_chapter4_local_series import validate_fixed

IMAGE = "sha256:b707c9a2844d0e6a8923c0d5e2ed8cd637ea463ff73a153cb536eade1da87231"
input_root = ROOT / "protocol/medium-inputs"
manifest = json.loads((input_root / "manifest.json").read_text(encoding="utf-8"))
case = manifest["conditions"][0]
document = json.loads((input_root / case["file"]).read_bytes())
assert digest(document) == case["sha256"]
paired_seed = case["pair_seeds"][0]
doc = document["documents"][int(paired_seed) % 64]
out = ROOT / "local/cloud-shard-qualification"
out.mkdir(parents=True, exist_ok=True)
reports = {}
common = {"schema": SCHEMA, "condition": 0, "repeat": 0,
          "input_sha256": case["sha256"], "seed": paired_seed, "context": doc}
for mode, pattern in PATTERNS.items():
    payload = common | {"treatment": mode}
    payload_path = out / f"{mode}-input.json"
    payload_path.write_bytes(canonical_bytes(payload))
    observed = []
    for phase, (_, workers) in enumerate(pattern):
        for lane in range(workers):
            command = [
                "docker", "run", "--rm", "--pull", "never", "--network", "none", "--read-only",
                "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
                "--mount", f"type=bind,source={ROOT},target=/bench/src,readonly",
                "--mount", f"type=bind,source={REPO / 'scripts'},target=/bench/scripts,readonly",
                "--mount", f"type=bind,source={payload_path},target=/input/shard.json,readonly",
                "-e", "PYTHONPATH=/bench/src:/bench/scripts:/app/python", "-e", "PYTHONDONTWRITEBYTECODE=1",
                "--entrypoint", "/usr/local/bin/python", IMAGE, "/bench/src/fixed_work_shard.py", "/input/shard.json", str(phase), str(lane),
            ]
            launched = subprocess.run(command, capture_output=True, timeout=30, check=False)
            if launched.returncode:
                raise RuntimeError(launched.stderr.decode(errors="replace"))
            row = json.loads(launched.stdout)
            assert row["input_payload_sha256"] == digest(payload) and row["rows_sha256"] == digest(row["rows"])
            assert row["context_id"] == doc["context_id"] and row["paired_seed"] == paired_seed
            assert row["phase"] == phase and row["lane"] == lane and row["work_duration_ns"] > 0
            assert [unit[0] for unit in row["rows"]] == slots_for(mode, phase, lane)
            (out / f"{mode}-{phase}-{lane}.json").write_bytes(launched.stdout)
            observed.extend(row["rows"])
    combined = sorted(observed, key=lambda unit: unit[0])
    assert len(combined) == 64 and [unit[0] for unit in combined] == list(range(64))
    validate_fixed(combined, doc, int(paired_seed), 192)
    reports[mode] = {"rows_sha256": digest(combined), "total_transitions": sum(unit[1] for unit in combined),
                     "shards": sum(workers for _, workers in pattern)}

for args in (("workers-1", 0, 1), ("workers-2", 1, 0), ("scheduled-1-2-1", 2, 1)):
    try:
        slots_for(*args)
    except ValueError:
        continue
    raise AssertionError("Out-of-scope lane accepted")
assert len({item["rows_sha256"] for item in reports.values()}) == 1
summary = {"image_digest": IMAGE, "network": False, "protocol": SCHEMA,
           "modes": reports, "purpose": "scientific work invariance, not cloud hardware timings"}
(out / "qualification.json").write_bytes(canonical_bytes(summary))
print(json.dumps(summary))
