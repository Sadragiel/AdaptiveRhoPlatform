"""Check ECS task lifetimes and version-pinned results for the S7 qualification."""
from __future__ import annotations

from datetime import datetime
from hashlib import sha256
import argparse
import json
from pathlib import Path
import re


PATTERNS = {"static-2": (2, 2, 2), "scheduled-1-2-1": (1, 2, 1)}
IDENTITY = re.compile(r"arn:aws:ecs:us-east-1:[0-9]{12}:task/adaptive-rho-dev-execution/[0-9a-f]{32}")
TASK_DEFINITION = re.compile(r"arn:aws:ecs:us-east-1:([0-9]{12}):task-definition/adaptive-rho-dev-worker:[1-9][0-9]*")
EXPERIMENT = re.compile(r"v2-medium-s7q-[0-9]{14}-bits(36|40)-(static2|scheduled121)")
SHA = re.compile(r"sha256:[0-9a-f]{64}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def timestamp(value):
    parsed = datetime.fromisoformat(value)
    require(parsed.utcoffset() is not None, "timestamp lacks explicit AWS offset")
    return parsed


def verify_run(plan, receipt, read_blob):
    require(EXPERIMENT.fullmatch(plan["experiment_id"]), "invalid S7 qualification identity")
    require(receipt["experiment_id"] == plan["experiment_id"], "foreign experiment")
    require(SHA.fullmatch(plan["configuration_hash"]) and receipt["configuration_hash"] == plan["configuration_hash"],
            "invalid or foreign input binding")
    require(plan["mode"] in PATTERNS, "unknown mode")
    require(plan["experiment_id"].endswith("-static2" if plan["mode"] == "static-2" else "-scheduled121"),
            "experiment identity and planned mode disagree")
    require(SHA.fullmatch(plan["image_digest"]), "worker image must be immutable")
    require(receipt["workflow_status"] == "SUCCEEDED" and receipt["accepted_callback_count"] == 1,
            "workflow completion or callback evidence missing")
    require(receipt["capacity_before"] == receipt["capacity_after"] == 0,
            "global capacity was not idle at both fences")
    require(not receipt["unsettled_launch_intents"], "unsettled ECS launch")

    ecs = receipt["ecs_describe_tasks"]
    require(not ecs["failures"] and len(ecs["tasks"]) == 2, "expected two exactly observed tasks")
    tasks = {task["taskArn"]: task for task in ecs["tasks"]}
    arns = receipt["launch_ack_task_arns"]
    require(len(tasks) == len(arns) == 2 and set(arns) == tasks.keys(), "launch inventory differs from ECS")
    definition = TASK_DEFINITION.fullmatch(plan["task_definition_arn"])
    require(definition is not None, "invalid task definition binding")
    expected_cluster = definition[1]
    for arn, task in tasks.items():
        require(IDENTITY.fullmatch(arn) and arn.split(":")[4] == expected_cluster, "foreign ECS task")
        require(task["taskDefinitionArn"] == plan["task_definition_arn"], "wrong task definition")
        require(task["lastStatus"] == "STOPPED"
                and timestamp(task["createdAt"]) <= timestamp(task["startedAt"]) < timestamp(task["stoppedAt"]),
                "task did not run and stop")
        tags = {tag["key"]: tag["value"] for tag in task["tags"]}
        require(len(tags) == len(task["tags"]) and tags.get("ExperimentId") == plan["experiment_id"]
                and tags.get("ConfigurationHash") == plan["configuration_hash"], "task tags do not bind this run")
        workers = [container for container in task["containers"] if container["name"] == "worker"]
        require(len(workers) == 1 and workers[0]["imageDigest"] == plan["image_digest"]
                and workers[0]["exitCode"] == 0, "worker image or exit status mismatch")

    phases = receipt["phases"]
    pattern = PATTERNS[plan["mode"]]
    require([phase["phase"] for phase in phases] == [0, 1, 2], "phase inventory mismatch")
    require([len(phase["shards"]) for phase in phases] == list(pattern), "wrong worker roster")
    assignments, work_rows, versions = [], [], set()
    previous_end = None
    for phase, width in zip(phases, (16, 32, 16), strict=True):
        begin, end = timestamp(phase["started_at"]), timestamp(phase["accepted_at"])
        require(begin < end and (previous_end is None or previous_end <= begin), "phase overlap or invalid bounds")
        previous_end = end
        workers = []
        for lane, shard in enumerate(phase["shards"]):
            arn = shard["task_arn"]
            require(arn in tasks and arn not in workers, "unbound or repeated phase worker")
            workers.append(arn)
            task = tasks[arn]
            require(timestamp(task["startedAt"]) <= begin < timestamp(task["stoppedAt"]), "worker absent at phase start")
            version, key, digest = shard.get("versionId"), shard["key"], shard["sha256"]
            prefix = f"jobs/execution/{plan['experiment_id']}/{plan['configuration_hash'].removeprefix('sha256:')}/"
            require(key.startswith(prefix) and "/../" not in key and isinstance(version, str) and version not in ("", "null")
                    and SHA.fullmatch(digest) and (key, version) not in versions, "invalid or reused S3 reference")
            versions.add((key, version))
            raw = read_blob(shard)
            require("sha256:" + sha256(raw).hexdigest() == digest, "S3 content hash mismatch")
            data = json.loads(raw)
            require(data["task_arn"] == arn and data["experiment_id"] == plan["experiment_id"]
                    and data["configuration_hash"] == plan["configuration_hash"]
                    and data["phase"] == phase["phase"] and data["lane"] == lane, "shard identity mismatch")
            start = sum((16, 32, 16)[:phase["phase"]])
            expected = list(range(start + lane, start + width, pattern[phase["phase"]]))
            require([row[0] for row in data["rows"]] == expected and all(row[1] == 192 for row in data["rows"]),
                    "shard work inventory mismatch")
            work_rows.extend(data["rows"])
        assignments.append(workers)

    primary, secondary = assignments[1]
    require(all(roster[0] == primary for roster in assignments), "primary task was replaced between phases")
    if plan["mode"] == "static-2":
        require(all(roster[1] == secondary for roster in assignments), "static secondary task was replaced")
        require(timestamp(tasks[secondary]["stoppedAt"]) >= timestamp(phases[2]["accepted_at"]),
                "static secondary retired before final acceptance")
    else:
        task = tasks[secondary]
        require(timestamp(task["createdAt"]) >= timestamp(phases[0]["accepted_at"]), "secondary launched too early")
        require(timestamp(task["stoppedAt"]) >= timestamp(phases[1]["accepted_at"]), "secondary retired before middle-phase acceptance")
        require(timestamp(task["stoppedAt"]) <= timestamp(phases[2]["started_at"]), "secondary survived into the final phase")
    require(timestamp(tasks[primary]["stoppedAt"]) >= timestamp(phases[2]["accepted_at"]), "primary retired before final acceptance")

    combined = json.dumps(sorted(work_rows), separators=(",", ":"), ensure_ascii=False).encode() + b"\n"
    digest = "sha256:" + sha256(combined).hexdigest()
    require(digest == plan["expected_work_sha256"], "fixed-work digest differs from independent reference")
    return {"experiment_id": plan["experiment_id"], "mode": plan["mode"], "transitions": 12_288,
            "work_sha256": digest, "primary_task_arn": primary, "secondary_task_arn": secondary}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    # Archive names derive from hashed object references rather than receipt paths.
    def read_blob(shard):
        name = sha256((shard["key"] + "\n" + shard["versionId"]).encode()).hexdigest()
        return (args.archive / (name + ".json")).read_bytes()
    print(json.dumps(verify_run(json.loads(args.plan.read_bytes()), json.loads(args.receipt.read_bytes()), read_blob)))


if __name__ == "__main__":
    main()
