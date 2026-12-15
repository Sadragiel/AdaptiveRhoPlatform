"""Freeze the unstarted qualification cells against the retained AWS deployment."""
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys


def read(file):
    return json.loads(file.read_bytes())


def digest(data):
    return "sha256:" + sha256(data).hexdigest()


def write(path, value):
    raw = value if isinstance(value, bytes) else (json.dumps(value, indent=2) + "\n").encode()
    if path.exists():
        if path.read_bytes() != raw:
            raise ValueError(f"Different output exists at {path}")
    else:
        with path.open("xb") as file:
            file.write(raw)
    return digest(raw)


def main(source, target):
    plan = read(source / "release-plan.json")
    original = source / "live" / "runs"
    static, failed, *future = plan["runs"]
    if static["mode"] != "static-2" or failed["mode"] != "scheduled-1-2-1" or len(future) != 2:
        raise ValueError("Unexpected qualification inventory")
    succeeded = read(original / static["experimentId"] / "terminal.json")["value"]
    missed = read(original / failed["experimentId"] / "terminal.json")["value"]
    if succeeded["status"] != "SUCCEEDED" or missed["status"] not in ("FAILED", "TIMED_OUT", "ABORTED"):
        raise ValueError("Predecessor requires version-pinned success and a separate terminal failure")
    for row in future:
        if (original / row["experimentId"] / "start-intent.json").exists():
            raise ValueError("Original future campaign has a start intent")
    if read(source / "live" / "journal" / "deployment-readback.json")["workerImage"] != plan["imageDigest"]:
        raise ValueError("Qualified worker was not deployed")
    evidence = read(original / failed["experimentId"] / "phase-deadline-readback.json")
    primary_arn = evidence["phase"]["ready0"]
    primary = next(task for task in evidence["tasks"] if task["arn"] == primary_arn)
    slots = read(original / failed["experimentId"] / "terminal-reconciliation.json")
    primary_slot = next(slot for slot in slots["launchSlots"] if slot["task"] == primary_arn)
    phase_start = datetime.fromisoformat(evidence["phase"]["started"])
    deadline = datetime.fromtimestamp(int(primary_slot["requested"]) + 180, tz=timezone.utc)
    if not (phase_start > deadline and primary["lastStatus"] == "STOPPED" and primary["exit"] == 1):
        raise ValueError("Observed failure does not prove the qualification deadline mismatch")

    previous = failed["experimentId"]
    replacement = previous.replace("20261208180000", "20261208193000")
    if replacement == previous:
        raise ValueError("Replacement must have a fresh campaign identity")
    rerun = failed | {"experimentId": replacement, "inputFile": replacement + ".json"}
    revised = [rerun, *(dict(row) for row in future)]
    (target / "qualification").mkdir(parents=True, exist_ok=True)
    (target / "live" / "journal").mkdir(parents=True, exist_ok=True)
    for row in revised:
        deadline_seconds = 300 if row["mode"] == "scheduled-1-2-1" else 180
        row["workerDeadlineSeconds"] = deadline_seconds
        row["reserveMicroUsd"] = 45_000 + 2 * (deadline_seconds + 60 + 20) * 18
        filename = failed["inputFile"] if row["experimentId"] == replacement else row["inputFile"]
        raw = (source / "qualification" / filename).read_bytes()
        if digest(raw) != row["inputSha256"]:
            raise ValueError("Frozen work input changed")
        write(target / "qualification" / row["inputFile"], raw)

    previous_reserved = sum(row["reserveMicroUsd"] for row in (static, failed)) + plan["ledger"]["previousReserved"]
    next_cap = previous_reserved + sum(row["reserveMicroUsd"] for row in revised)
    if slots["cap"] != plan["ledger"]["cap"] or slots["reserved"] != previous_reserved or slots["capacity"] != 0:
        raise ValueError("Terminal ledger or capacity differs from the intent")
    continuation = plan | {"runs": revised, "replacesTerminalRun": {"experimentId": previous, "status": missed["status"],
        "terminalSha256": digest((original / previous / "terminal.json").read_bytes()), "primaryDeadline": deadline.isoformat(),
        "thirdPhaseStarted": phase_start.isoformat()},
        "ledger": {"previousReserved": previous_reserved, "previousCap": plan["ledger"]["cap"], "cap": next_cap}}
    plan_sha = write(target / "release-plan.json", continuation)
    adoption = read(source / "live" / "journal" / "deployment-readback.json")
    write(target / "live" / "journal" / "deployment-readback.json", adoption | {"planHash": plan_sha,
        "adoptionOfPlanHash": adoption["planHash"], "adoptedWithoutDeployment": True})
    inline_statements = []
    for file in ("operations-candidate.json", "ready-candidate.json"):
        current = (source / file).read_bytes()
        expected = file.replace("candidate", "expected")
        write(target / expected, current)
        for statement in json.loads(current)["Statement"]:
            raw = json.dumps(statement, separators=(",", ":"))
            if previous not in raw:
                continue
            projected = json.loads(raw.replace(previous, replacement))
            if file.startswith("ready"):
                if projected["Sid"] == "ReadExactStageAAdmission":
                    keys = projected["Condition"]["ForAllValues:StringEquals"]
                    keys["dynamodb:LeadingKeys"] = [key for key in keys["dynamodb:LeadingKeys"] if replacement in key]
                else:
                    scope = projected["Resource"]
                    projected["Resource"] = [arn for arn in scope if replacement in arn]
                    if len(projected["Resource"]) != 1:
                        raise ValueError("Expected a single exact recovery resource")
            inline_statements.append(projected)
    if {row["Sid"] for row in inline_statements} != {"AdmitPhasedStudy36Scheduled", "ReadExactStageAAdmission",
            "PutStageAExactInput", "ReadStageAVersionedArtifacts", "InspectStageAExecutions"}:
        raise ValueError("Unexpected exact recovery IAM projection")
    write(target / "recovery-inline-policy.json", {"Version": "2012-10-17", "Statement": inline_statements})
    for file in ("zip-version-receipts.json", "execution-role-zip-grant.json"):
        write(target / "live" / file, (source / "live" / file).read_bytes())
    print(json.dumps({"status": "READY_AFTER_TERMINAL_RECONCILIATION", "planSha256": plan_sha,
                      "cap": next_cap, "reserved": previous_reserved, "retainedImage": plan["imageDigest"]}))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
