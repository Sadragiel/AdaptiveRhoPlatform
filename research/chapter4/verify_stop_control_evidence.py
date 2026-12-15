"""Verify archived Stage A values, independent of the production Node validator."""
import base64
import csv
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import sys

root = Path(__file__).resolve().parent
repo = Path(sys.argv[1])
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
from verify_chapter4_local_series import reference_mul

folder = root / "technical/stop-control-witness-raw"
inventory = json.loads((folder / "inventory.json").read_text(encoding="utf-8"))
financial = json.loads((root / "technical/financial-readback-stage-a-witness.json").read_text(encoding="utf-8"))
assert inventory["state"] == "SUCCEEDED" and financial["capacity"] == "0" and financial["watchdog"] == "OK"
certified = (
    (36, 166146323731, (61090080668, 88342143401)),
    (40, 2469736892107, (2129872694715, 139698197490)),
)
for artifact in inventory["artifacts"]:
    data = (folder / artifact["file"]).read_bytes()
    assert "sha256:" + sha256(data).hexdigest() == artifact["sha256"] == artifact["s3"]["sha256"]
    assert len(data) == artifact["s3"]["bytes"] and artifact["s3"]["versionId"] not in ("", "null")
coordinator = json.loads((folder / "coordinator-result.json").read_bytes())
assert coordinator["experiment_id"] == inventory["run"].split(":")[-1]
assert coordinator["partitions"] == [record["s3"] for record in inventory["artifacts"][1:]]
assert coordinator["stop_codes"] == ["UserInitiated", "UserInitiated"]
task_ids = {record["arn"]: record for record in inventory["taskObservations"]}
assert len(task_ids) == 2
parse_time = datetime.fromisoformat
rows = []
for lane, (bits, modulus, generator) in enumerate(certified):
    artifact = inventory["artifacts"][lane + 1]
    outer = json.loads((folder / artifact["file"]).read_bytes())
    record = json.loads(base64.b64decode(outer["result_base64"], validate=True))
    assert tuple(map(int, record["point"])) == reference_mul(generator, 4096, modulus, 1)
    assert record["partition_index"] == lane and record["experiment_id"] == coordinator["experiment_id"]
    assert record["input_sha256"] == coordinator["configuration_hash"]
    assert record["context_sha256"] == coordinator["summaries"][lane]["context_sha256"]
    ecs = task_ids[coordinator["task_arns"][lane]]
    assert ecs["exitCode"] == 0 and ecs["status"] == "STOPPED" and ecs["image"] == coordinator["image_digest"]
    assert ecs["reason"] == "Adaptive Rho bounded watchdog stop" and ecs["stopCode"] == "UserInitiated"
    created, running, stopping, stopped = (parse_time(ecs[k]) for k in ("created", "started", "stopping", "stopped"))
    assert created < running < stopping < stopped
    rows.append({"experiment_id": coordinator["experiment_id"], "context_bits": bits, "partition": lane,
                 "outcome": "control_ready", "worker_image_sha256": ecs["image"],
                 "ecs_task_definition": ecs["definition"], "ecs_task_arn": ecs["arn"],
                 "cold_start_s": (running - created).total_seconds(),
                 "running_until_stop_s": (stopping - running).total_seconds(),
                 "ecs_teardown_s": (stopped - stopping).total_seconds(),
                 "stop_code": ecs["stopCode"], "exit_code": ecs["exitCode"],
                 "result_version_id": artifact["s3"]["versionId"], "result_sha256": artifact["sha256"]})
with (root / "technical/stop-control-witness.csv").open("w", newline="", encoding="utf-8") as csvfile:
    writer = csv.DictWriter(csvfile, fieldnames=rows[0])
    writer.writeheader()
    writer.writerows(rows)
print("PASS: 2 exact pinned task receipts, 2 independently verified curve-point witnesses and capacity 0")
