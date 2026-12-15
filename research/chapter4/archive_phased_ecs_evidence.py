"""Archive the qualification receipts without treating them as main study data."""
import argparse
import csv
from datetime import datetime
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path

from verify_ecs_phase_reuse import verify_run


def read(file):
    return json.loads(file.read_bytes())


def content_sha(data):
    return "sha256:" + sha256(data).hexdigest()


def write_exact(file, raw):
    if file.exists():
        if file.read_bytes() != raw:
            raise ValueError(f"Archive already contains different bytes: {file}")
    else:
        with file.open("xb") as target:
            target.write(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("--continuation", type=Path)
    args = parser.parse_args()
    stage = args.release.resolve()
    plan = read(stage / "release-plan.json")
    target = Path(__file__).resolve().parent / "technical"
    archive = target / "phased-ecs-qualification-raw"
    archive.mkdir(exist_ok=True)
    index = {"scope": "technical qualification, excluded from scientific aggregation", "runs": []}
    sources = [(stage, run) for run in plan["runs"]]
    if args.continuation:
        continuation = args.continuation.resolve()
        revised = read(continuation / "release-plan.json")
        missed = revised["replacesTerminalRun"]
        if missed["experimentId"] != plan["runs"][1]["experimentId"] or revised["imageDigest"] != plan["imageDigest"]:
            raise ValueError("Continuation does not bind the original failed cell and worker")
        rejected = stage / "live" / "runs" / missed["experimentId"]
        files = ("terminal.json", "phase-deadline-readback.json", "terminal-reconciliation.json")
        if content_sha((rejected / files[0]).read_bytes()) != missed["terminalSha256"]:
            raise ValueError("Replaced terminal evidence differs")
        failed_archive = archive / missed["experimentId"]
        failed_archive.mkdir(exist_ok=True)
        receipts = []
        for name in files:
            raw = (rejected / name).read_bytes()
            write_exact(failed_archive / name, raw)
            receipts.append({"file": name, "sha256": content_sha(raw)})
        index["replaced_failed_attempt"] = {"id": missed["experimentId"], "status": missed["status"],
                                            "reserved_micro_usd": plan["runs"][1]["reserveMicroUsd"],
                                            "receipts": receipts}
        sources = [(stage, plan["runs"][0])] + [(continuation, run) for run in revised["runs"]]
    metrics = []
    for release, run in sources:
        id = run["experimentId"]
        source = release / "live" / "runs" / id
        if not (source / "terminal.json").exists():
            raise ValueError(f"Missing terminal receipt for {id}")
        result = read(source / "terminal.json")["value"]
        if result["status"] != "SUCCEEDED":
            raise ValueError(f"Qualification workflow failed: {id}")
        proof = read(source / "ecs-phase-readback.json")
        proof_plan = read(source / "ecs-phase-plan.json")
        stored = archive / id
        stored.mkdir(exist_ok=True)
        objects = []

        def blob(shard):
            name = sha256((shard["key"] + "\n" + shard["versionId"]).encode()).hexdigest() + ".json"
            raw = (source / name).read_bytes()
            write_exact(stored / name, raw)
            objects.append({"file": name, "key": shard["key"], "version_id": shard["versionId"], "sha256": content_sha(raw)})
            return raw

        verified = verify_run(proof_plan, proof, blob)
        if verified["work_sha256"] != run["workSha256"]:
            raise ValueError(f"Unexpected work reference: {id}")
        receipts = []
        for name in ("ecs-phase-plan.json", "ecs-phase-readback.json", "start-ack.json", "admission-ack.json",
                     "input-ack.json", "terminal.json"):
            raw = (source / name).read_bytes()
            write_exact(stored / name, raw)
            receipts.append({"file": name, "sha256": content_sha(raw)})
        index["runs"].append({"id": id, "workflow_arn": result["executionArn"], "result_artifact": result["artifact"],
                             "input_artifact": read(source / "input-ack.json")["value"], "receipts": receipts, "phase_objects": objects})
        tasks = result["tasks"]
        billable = sum(task["billableSecondsUpperEstimate"] for task in tasks)
        seconds = (datetime.fromisoformat(result["workflowStoppedAt"]) - datetime.fromisoformat(result["workflowStartedAt"])).total_seconds()
        metrics.append({"experiment_id": id, "subgroup_bits": run["subgroupBits"], "mode": run["mode"],
                        "fixed_transitions": verified["transitions"], "work_sha256": verified["work_sha256"],
                        "worker_roster": "→".join(str(len(p["shards"])) for p in proof["phases"]),
                        "ecs_starts": len(tasks), "workflow_wall_seconds": f"{seconds:.3f}", "billed_worker_seconds_upper": billable,
                        "compute_ipv4_estimated_micro_usd": billable * 18, "reserved_micro_usd": run["reserveMicroUsd"],
                        "result_version_id": result["artifact"]["versionId"], "result_sha256": result["artifact"]["sha256"]})
    if len(metrics) != 4 or {(r["subgroup_bits"], r["mode"]) for r in metrics} != {
        (bits, mode) for bits in (36, 40) for mode in ("static-2", "scheduled-1-2-1")
    }:
        raise ValueError("Unexpected qualification series")
    for bits in (36, 40):
        if len({m["work_sha256"] for m in metrics if m["subgroup_bits"] == bits}) != 1:
            raise ValueError("Paired work hashes differ")
    csv_path = target / "s7-phased-ecs-qualification.csv"
    text = StringIO(newline="")
    writer = csv.DictWriter(text, fieldnames=list(metrics[0]))
    writer.writeheader()
    writer.writerows(metrics)
    write_exact(csv_path, text.getvalue().encode())
    write_exact(archive / "inventory.json", (json.dumps(index, ensure_ascii=False, indent=2) + "\n").encode())
    print(json.dumps({"verifiedRuns": 4, "workersStopped": sum(m["ecs_starts"] for m in metrics),
                      "reservedMicroUsd": sum(m["reserved_micro_usd"] for m in metrics),
                      "computeIpv4EstimatedMicroUsd": sum(m["compute_ipv4_estimated_micro_usd"] for m in metrics),
                      "csvSha256": content_sha(csv_path.read_bytes())}))


if __name__ == "__main__":
    main()
