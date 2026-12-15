"""Qualify the small AWS sample independently before using its timing contracts."""
from collections import defaultdict
import csv
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import sys

from verify_cloud_measurement import require, utc_us, verify_task_intervals

repo, package = map(Path, sys.argv[1:3])
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
from adaptive_rho.spectral.pipeline import canonical_bytes
from verify_chapter4_local_series import validate_fixed

root = Path(__file__).resolve().parent
plan = json.loads((package / "release-plan.json").read_bytes())
require(len(plan["runs"]) == 4 and plan["purpose"].startswith("Qualification only"), "Wrong qualification plan")
rows, pairs = [], defaultdict(list)
for method in plan["runs"]:
    identity = method["experimentId"]
    run = package / "live" / "runs" / identity
    terminal_bytes = (run / "terminal.json").read_bytes()
    terminal = json.loads(terminal_bytes)["value"]
    report = terminal["report"]
    require(terminal["status"] == "SUCCEEDED" and terminal["executionArn"].endswith(":" + identity),
            "Missing successful cloud terminal receipt")
    require(report["configuration_hash"] == method["inputSha256"] and report["image_digest"] == plan["imageDigest"],
            "Foreign cloud report")
    require(terminal["artifact"]["versionId"] not in ("", None, "null"), "Report version absent")
    require(sum(event["type"] == "TaskSucceeded" for event in terminal["history"]) == 1,
            "Exactly one successful callback expected")
    input_blob = (package / "qualification" / method["inputFile"]).read_bytes()
    require("sha256:" + sha256(input_blob).hexdigest() == method["inputSha256"], "Frozen input digest mismatch")
    document = json.loads(input_blob)
    merged = []
    workers = method["concurrentWorkers"]
    for lane, version in enumerate(report["partitions"]):
        require(version["versionId"] not in ("", None, "null"), "Partition version absent")
        raw = (run / (version["sha256"].replace(":", "-") + ".json")).read_bytes()
        require("sha256:" + sha256(raw).hexdigest() == version["sha256"] and len(raw) == version["bytes"],
                "Exact partition raw bytes absent")
        entry = json.loads(raw)
        require(entry["schema"] == "chapter4-cloud-fixed-work-shard.1" and entry["context_id"] == document["context"]["context_id"]
                and entry["input_payload_sha256"] == method["inputSha256"] and int(entry["paired_seed"]) == int(document["seed"])
                and entry["phase"] == 0 and entry["lane"] == lane, "Partition provenance mismatch")
        require("sha256:" + sha256(canonical_bytes(entry["rows"])).hexdigest() == entry["rows_sha256"], "Rows mutated")
        require([row[0] for row in entry["rows"]] == list(range(lane, 64, workers)), "Incomplete shard")
        merged.extend(entry["rows"])
    merged.sort(key=lambda row: row[0])
    require(len(merged) == 64 and len(report["partitions"]) == workers and sum(row[1] for row in merged) == 12288,
            "Incomplete measured work")
    validate_fixed(merged, document["context"], int(document["seed"]), 192)
    digest = "sha256:" + sha256(canonical_bytes(merged)).hexdigest()
    require(digest == report["merged_work_sha256"] == method["workSha256"], "Independent fixed-work outcome differs")
    intervals = verify_task_intervals([{
        "task_arn": task["arn"], "image_digest": plan["imageDigest"], "status": "STOPPED",
        "created_at": task["createdAt"], "pull_started_at": task["pullStartedAt"],
        "started_at": task["startedAt"], "stopped_at": task["stoppedAt"],
    } for task in terminal["tasks"]], plan["imageDigest"])
    require(intervals["physical_tasks"] == workers, "Wrong physical ECS task count")
    container_overlap_us = 0
    if workers == 2:
        first_stop = min(utc_us(task["stoppedAt"]) for task in terminal["tasks"])
        last_start = max(utc_us(task["startedAt"]) for task in terminal["tasks"])
        container_overlap_us = max(0, first_stop - last_start)
    wall = Decimal(utc_us(terminal["workflowStoppedAt"]) - utc_us(terminal["workflowStartedAt"])) / 10**6
    require(wall > 0, "Nonpositive calendar interval")
    datum = {"experiment_id": identity, "scope": "qualification", "subgroup_bits": method["subgroupBits"],
             "workers": workers, "peak_reserved_workers": intervals["peak_reserved_workers"],
             "workflow_elapsed_s": str(wall), "worker_compute_s_sum": str(Decimal(sum(report["work_duration_ns"])) / 10**9),
             "worker_running_s_sum": intervals["observed_container_running_seconds"],
             "two_worker_container_overlap_s": str(Decimal(container_overlap_us) / 10**6) if workers == 2 else "",
             "billed_s_upper_estimate": intervals["estimated_billed_worker_seconds"],
             "transitions": 12288, "work_sha256": digest, "image_digest": plan["imageDigest"],
             "result_version_id": terminal["artifact"]["versionId"], "result_sha256": terminal["artifact"]["sha256"],
             "terminal_receipt_sha256": "sha256:" + sha256(terminal_bytes).hexdigest()}
    pairs[method["subgroupBits"]].append((workers, document["context"]["context_id"], document["seed"], digest))
    rows.append(datum)
for group in pairs.values():
    require(sorted(row[0] for row in group) == [1, 2] and len({row[1:] for row in group}) == 1, "Unpaired qualification runs")
with (root / "technical/s6-small-aws-qualification.csv").open("w", encoding="utf-8", newline="") as output:
    writer = csv.DictWriter(output, fieldnames=rows[0].keys())
    writer.writeheader()
    writer.writerows(rows)
print("PASS: four version-pinned qualification records and two independently verified paired workloads")
