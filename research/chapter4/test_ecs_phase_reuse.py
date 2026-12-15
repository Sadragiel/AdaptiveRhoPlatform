"""Pair the offline work vectors with simulated ECS and artifact receipts."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import unittest

from verify_ecs_phase_reuse import PATTERNS, verify_run


ROOT = Path(__file__).parent / "local" / "ecs-phase-reuse-qualification"
ACCOUNT = "123456789012"
IMAGE = "sha256:" + "a" * 64


def encode(data):
    return json.dumps(data, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode() + b"\n"


def fixture(bits, mode):
    ref = json.loads((ROOT / f"bits-{bits}.json").read_bytes())["trials"][mode]
    suffix = "static2" if mode == "static-2" else "scheduled121"
    experiment = f"v2-medium-s7q-20261201000001-bits{bits}-{suffix}"
    config = "sha256:" + sha256(encode(ref["input"])).hexdigest()
    definition = f"arn:aws:ecs:us-east-1:{ACCOUNT}:task-definition/adaptive-rho-dev-worker:42"
    tasks = [f"arn:aws:ecs:us-east-1:{ACCOUNT}:task/adaptive-rho-dev-execution/{digit * 32}" for digit in "ab"]
    plan = {"experiment_id": experiment, "configuration_hash": config, "task_definition_arn": definition,
            "image_digest": IMAGE, "mode": mode, "expected_work_sha256": ref["trial"]["tally"]["rows_sha256"]}

    def at(second):
        return f"2026-12-08T16:00:{second:02}Z"

    observed, phases, blobs = [], [], {}
    for lane, task in enumerate(tasks):
        created, started, stopped = (0, 1, 41) if lane == 0 or mode == "static-2" else (17, 19, 27)
        observed.append({"taskArn": task, "taskDefinitionArn": definition, "lastStatus": "STOPPED",
                         "createdAt": at(created), "startedAt": at(started), "stoppedAt": at(stopped),
                         "tags": [{"key": "ExperimentId", "value": experiment}, {"key": "ConfigurationHash", "value": config}],
                         "containers": [{"name": "worker", "imageDigest": IMAGE, "exitCode": 0}]})
    for phase, result in enumerate(ref["trial"]["phases"]):
        shards = []
        for lane, worker in enumerate(result["workers"]):
            key = f"jobs/execution/{experiment}/{config[7:]}/phase-{phase}/lane-{lane}.json"
            raw = encode({"task_arn": tasks[lane], "experiment_id": experiment, "configuration_hash": config,
                          "phase": phase, "lane": lane, "rows": worker["result"]["rows"]})
            shards.append({"task_arn": tasks[lane], "key": key, "versionId": f"test-version-{phase}-{lane}",
                           "sha256": "sha256:" + sha256(raw).hexdigest()})
            blobs[key] = raw
        phases.append({"phase": phase, "started_at": at(10 * (phase + 1)),
                       "accepted_at": at(10 * (phase + 1) + 6), "shards": shards})

    receipt = {"experiment_id": experiment, "configuration_hash": config, "workflow_status": "SUCCEEDED",
               "accepted_callback_count": 1, "capacity_before": 0, "capacity_after": 0,
               "unsettled_launch_intents": [], "launch_ack_task_arns": tasks,
               "ecs_describe_tasks": {"tasks": observed, "failures": []}, "phases": phases}
    return plan, receipt, lambda shard: blobs[shard["key"]]


class EvidenceTest(unittest.TestCase):
    def test_paired_profiles_on_both_subgroup_sizes(self):
        for bits in (36, 40):
            observed = [verify_run(*fixture(bits, mode)) for mode in PATTERNS]
            self.assertEqual(observed[0]["work_sha256"], observed[1]["work_sha256"])
            self.assertEqual([item["transitions"] for item in observed], [12288, 12288])

    def reject(self, mutate, message):
        plan, receipt, read = fixture(40, "scheduled-1-2-1")
        mutate(receipt)
        with self.assertRaisesRegex(ValueError, message):
            verify_run(plan, receipt, read)

    def test_rejects_missing_stop(self):
        self.reject(lambda r: r["ecs_describe_tasks"]["tasks"][1].update(lastStatus="RUNNING"), "did not run and stop")

    def test_rejects_late_stop(self):
        self.reject(lambda r: r["ecs_describe_tasks"]["tasks"][1].update(stoppedAt="2026-12-08T16:00:31Z"), "survived")

    def test_rejects_early_launch(self):
        self.reject(lambda r: r["ecs_describe_tasks"]["tasks"][1].update(createdAt="2026-12-08T16:00:15Z"), "too early")

    def test_rejects_wrong_image(self):
        self.reject(lambda r: r["ecs_describe_tasks"]["tasks"][0]["containers"][0].update(imageDigest="sha256:" + "b" * 64),
                    "worker image")

    def test_rejects_unreleased_capacity(self):
        self.reject(lambda r: r.update(capacity_after=1), "capacity")

    def test_rejects_missing_version(self):
        self.reject(lambda r: r["phases"][2]["shards"][0].update(versionId="null"), "invalid or reused S3 reference")

    def test_rejects_corrupt_stored_shard(self):
        plan, receipt, read = fixture(40, "scheduled-1-2-1")
        with self.assertRaisesRegex(ValueError, "content hash mismatch"):
            verify_run(plan, receipt, lambda shard: read(shard) + b" ")

    def test_rejects_relaunched_primary(self):
        plan, receipt, read = fixture(40, "scheduled-1-2-1")
        primary = receipt["ecs_describe_tasks"]["tasks"][0]
        replacement = deepcopy(primary)
        replacement["taskArn"] = primary["taskArn"].removesuffix("a" * 32) + "c" * 32
        receipt["ecs_describe_tasks"]["tasks"].append(replacement)
        receipt["launch_ack_task_arns"].append(replacement["taskArn"])
        receipt["phases"][2]["shards"][0]["task_arn"] = replacement["taskArn"]
        with self.assertRaisesRegex(ValueError, "expected two exactly observed tasks"):
            verify_run(plan, receipt, read)


if __name__ == "__main__":
    unittest.main()
