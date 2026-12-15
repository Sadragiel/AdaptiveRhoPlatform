import copy
import hashlib
import unittest

from verify_cloud_measurement import audit, verify_pair, verify_task_intervals, verify_worker_download

HASH = "sha256:" + "a" * 64


def task(index):
    return {
        "task_arn": f"arn:aws:ecs:us-east-1:000000000000:task/fixture/{index}",
        "image_digest": HASH, "status": "STOPPED",
        "created_at": "2026-12-08T01:00:00+00:00",
        "pull_started_at": "2026-12-08T01:00:02+00:00",
        "started_at": "2026-12-08T01:00:07+00:00",
        "stopped_at": "2026-12-08T01:00:55.100000+00:00",
    }


def fixture(workers):
    frozen = {"block": "S6", "condition": 0, "repeat": 0, "treatment": f"workers-{workers}", "paired_seed": "1024", "input_sha256": HASH}
    tasks = [task(index) for index in range(workers)]
    record = frozen | {
        "image_digest": HASH, "protocol_sha256": HASH, "ecs_readback": tasks, "global_capacity_after": 0,
        "coordinator_start_ns": 1, "coordinator_end_ns": 20300000000,
        "phases": [{"dispatch_ns": 2, "accepted_ns": 20000000000, "workers": workers,
                    "task_arns": [value["task_arn"] for value in tasks], "worker_active_ns": [1000000000] * workers}],
        "normalized_transitions": 12288, "merged_work_sha256": HASH,
    }
    return frozen, record


class CloudMeasurementTest(unittest.TestCase):
    def test_paired_work_and_minimum_billing_keep_separate_clocks(self):
        one, left = fixture(1)
        two, right = fixture(2)
        first, second = audit(left, one), audit(right, two)
        verify_pair(left, right, first, second)
        self.assertEqual(first["estimated_billed_worker_seconds"], 60)
        self.assertEqual(second["estimated_billed_worker_seconds"], 120)
        self.assertEqual(second["observed_container_running_seconds"], "96.2")
        self.assertEqual(second["measured_work_seconds"], "2")
        self.assertEqual(second["peak_reserved_workers"], 2)
        with self.assertRaisesRegex(ValueError, "Fixed-work results"):
            verify_pair(left, right, first, second | {"merged_work_sha256": "sha256:" + "b" * 64})

    def test_foreign_image_invalid_phase_and_three_workers_fail(self):
        with self.assertRaisesRegex(ValueError, "cap"):
            verify_task_intervals([task(1), task(2), task(3)], HASH)
        frozen, record = fixture(2)
        record["phases"][0]["task_arns"] = [task(0)["task_arn"], task(4)["task_arn"]]
        with self.assertRaisesRegex(ValueError, "identity"):
            audit(record, frozen)
        frozen, record = fixture(2)
        record["ecs_readback"][0]["image_digest"] = "sha256:" + "b" * 64
        with self.assertRaisesRegex(ValueError, "Foreign"):
            audit(record, frozen)

    def test_unsolved_package_rows_affect_counts_and_repeated_targets_fail(self):
        frozen, record = fixture(2)
        targets = [f"target-{i:02}" for i in range(64)]
        frozen = frozen | {"block": "S8", "treatment": "full", "context_ids": targets}
        record = record | {"block": "S8", "treatment": "full", "rows": [
            {"context_id": target, "status": "solved" if i == 0 else "timeout", "transitions": 100,
             "independent_equation_pass": i == 0}
            for i, target in enumerate(targets)
        ]}
        record["phases"] = [
            {"dispatch_ns": 2 + phase*5000000000, "accepted_ns": 5000000000 + phase*5000000000, "workers": workers,
             "task_arns": [task(index)["task_arn"] for index in range(workers)], "worker_active_ns": [500000000] * workers}
            for phase, workers in enumerate((1, 2, 1))
        ]
        summary = audit(record, frozen)
        self.assertEqual(summary["counts"], {"solved": 1, "timeout": 63})
        self.assertFalse(summary["fully_solved"])
        self.assertEqual(summary["modeled_package_cost_usd"], "0.00210")
        duplicate = copy.deepcopy(record)
        duplicate["rows"][1]["context_id"] = targets[0]
        with self.assertRaisesRegex(ValueError, "inventory"):
            audit(duplicate, frozen)
        record["rows"][0]["independent_equation_pass"] = False
        with self.assertRaisesRegex(ValueError, "equation"):
            audit(record, frozen)

    def test_version_and_object_bytes_are_both_bound(self):
        raw = b'{"phase":1}'
        ref = {"version_id": "fixture", "size_bytes": len(raw), "sha256": "sha256:" + hashlib.sha256(raw).hexdigest()}
        self.assertEqual(verify_worker_download(ref, raw, "fixture"), {"phase": 1})
        with self.assertRaisesRegex(ValueError, "version"):
            verify_worker_download(ref, raw, "other")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            verify_worker_download(ref, raw.replace(b"1", b"2"), "fixture")


if __name__ == "__main__":
    unittest.main()
