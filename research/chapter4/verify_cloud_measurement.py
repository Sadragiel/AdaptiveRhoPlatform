"""Verify the ECS and coordinator measurement boundary for a single study record."""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING
import hashlib
import json
import re

DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
STATUSES = {"solved", "complete", "timeout", "work_limit", "uninformative", "selection_failed", "worker_error", "infra_error"}
NS = 10**9


def require(ok, message):
    if not ok:
        raise ValueError(message)


def utc_us(value):
    dt = datetime.fromisoformat(value)
    require(dt.tzinfo is not None, "ECS timestamp lacks timezone")
    unix_zero = datetime(1970, 1, 1, tzinfo=timezone.utc)
    delta = dt - unix_zero
    return (delta.days * 86400 + delta.seconds) * 10**6 + delta.microseconds


def verify_worker_download(reference, content, observed_version):
    require(observed_version not in ("", None, "null") and reference["version_id"] == observed_version, "S3 version mismatch")
    require(len(content) == reference["size_bytes"], "S3 object size mismatch")
    observed = "sha256:" + hashlib.sha256(content).hexdigest()
    require(observed == reference["sha256"], "S3 object SHA-256 mismatch")
    return json.loads(content)


def verify_task_intervals(tasks, permitted_image):
    require(bool(tasks) and DIGEST.fullmatch(permitted_image), "Missing exact ECS task evidence")
    ids, overlap = set(), []
    worker_elapsed_us = billed_s = 0
    for task in tasks:
        arn = task["task_arn"]
        require(arn not in ids and arn.startswith("arn:aws:ecs:") and task["image_digest"] == permitted_image and task["status"] == "STOPPED",
                "Foreign, repeated, or still active ECS task")
        ids.add(arn)
        created, pull, stopped = (utc_us(task[field]) for field in ("created_at", "pull_started_at", "stopped_at"))
        require(created <= pull <= stopped, "Invalid ECS billing interval")
        bill = (Decimal(stopped - pull) / 10**6).to_integral_value(rounding=ROUND_CEILING)
        billed_s += max(60, int(bill))
        # Count a reserved ECS slot from creation through STOPPED, including provisioning.
        overlap.extend(((created, 1), (stopped, -1)))
        if task.get("started_at"):
            started = utc_us(task["started_at"])
            require(pull <= started < stopped, "Invalid worker running interval")
            worker_elapsed_us += stopped - started
    active = peak = 0
    for _, change in sorted(overlap):
        active += change
        require(0 <= active <= 2, "AWS executor cap or timestamp order exceeded")
        peak = max(peak, active)
    require(active == 0, "Unreleased AWS executor capacity")
    return {"physical_tasks": len(ids), "peak_reserved_workers": peak,
            "observed_container_running_seconds": str(Decimal(worker_elapsed_us)/10**6),
            "estimated_billed_worker_seconds": billed_s}


def audit(record, frozen):
    for key in ("block", "condition", "repeat", "treatment", "input_sha256", "paired_seed"):
        require(str(record[key]) == str(frozen[key]), f"Frozen input mismatch: {key}")
    for key in ("image_digest", "protocol_sha256"):
        require(bool(DIGEST.fullmatch(record[key])), f"Missing {key}")
    stage_start = record["coordinator_start_ns"]
    stage_end = record["coordinator_end_ns"]
    require(type(stage_start) is int and type(stage_end) is int and 0 < stage_start < stage_end, "Invalid coordinator timing")
    phases = record["phases"]
    require(bool(phases), "No coordinator phase intervals")
    timing_previous = stage_start
    assigned = set()
    work_time_ns = 0
    observed_task_ids = {task["task_arn"] for task in record["ecs_readback"]}
    for phase in phases:
        x, y = phase["dispatch_ns"], phase["accepted_ns"]
        require(timing_previous <= x < y <= stage_end, "Invalid coordinator phase boundary")
        workers = phase["workers"]
        task_ids = set(phase["task_arns"])
        require(type(workers) is int and 1 <= workers <= 2 and len(task_ids) == len(phase["task_arns"]) == workers
                and task_ids <= observed_task_ids, "Phase executor count or task identity differs")
        assigned |= task_ids
        running = phase["worker_active_ns"]
        require(len(running) == workers and all(type(value) is int and 0 < value <= y-x for value in running),
                "Phase worker-clock duration is invalid")
        work_time_ns += sum(running)
        timing_previous = y
    require(assigned == observed_task_ids, "Unaccounted ECS task")
    metrics = verify_task_intervals(record["ecs_readback"], record["image_digest"])
    require(record["global_capacity_after"] == 0, "Global capacity was not released")
    result = dict(metrics, end_to_end_seconds=str(Decimal(stage_end-stage_start)/NS),
                  measured_work_seconds=str(Decimal(work_time_ns)/NS))
    if record["block"] in ("S6", "S7"):
        require(record["normalized_transitions"] == 12288, "Fixed work differs")
        require(bool(DIGEST.fullmatch(record["merged_work_sha256"])), "Missing fixed work digest")
        fixed_profiles = {"workers-1": [1], "workers-2": [2], "static-2": [2,2,2], "scheduled-1-2-1": [1,2,1]}
        require([phase["workers"] for phase in phases] == fixed_profiles[record["treatment"]], "Executor profile mismatch")
        result["merged_work_sha256"] = record["merged_work_sha256"]
    else:
        require(record["block"] == "S8", "Unknown study block")
        require(record["treatment"] in {"baseline", "spectral", "arithmetic-walk", "static-dp", "scheduled-dp", "full"},
                "Unknown package configuration")
        expected_workers = [1, 2, 1] if record["treatment"] in {"scheduled-dp", "full"} else [2, 2, 2]
        require([phase["workers"] for phase in phases] == expected_workers, "Package executor profile mismatch")
        require(len(record["rows"]) == 64, "Package is missing terminal task observations")
        targets = set(frozen["context_ids"])
        require(len(targets) == len(frozen["context_ids"]) == 64 and {row["context_id"] for row in record["rows"]} == targets,
                "Package target inventory differs")
        counts = Counter()
        for row in record["rows"]:
            status = row["status"]
            require(status in STATUSES and status != "complete", "Invalid package outcome")
            require(type(row["transitions"]) is int and row["transitions"] >= 0, "Invalid transition count")
            require((status == "solved") == (row["independent_equation_pass"] is True), "Package independent equation check mismatch")
            counts[status] += 1
        require(sum(counts.values()) == 64, "Task coverage lost")
        result["counts"] = dict(sorted(counts.items()))
        result["fully_solved"] = counts["solved"] == 64
        running = Decimal(result["measured_work_seconds"])
        result["modeled_package_cost_usd"] = str(Decimal("0.002") + Decimal("0.00005") * running)
    return result


def verify_pair(a, b, a_summary, b_summary):
    left = tuple(str(a[key]) for key in ("block", "condition", "repeat", "input_sha256", "paired_seed"))
    right = tuple(str(b[key]) for key in ("block", "condition", "repeat", "input_sha256", "paired_seed"))
    require(left == right and a["treatment"] != b["treatment"], "Unpaired study comparison")
    if a["block"] in ("S6","S7"):
        require(a_summary["merged_work_sha256"] == b_summary["merged_work_sha256"], "Fixed-work results differ between treatments")
