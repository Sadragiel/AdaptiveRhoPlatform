"""Archive broker qualification evidence and independently verify the ECS phase roster."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from verify_ecs_phase_reuse import verify_run


HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parents[1] / "tmp/chapter4-local-work/ch4-research-one-time-admin"
sys.path.insert(0, str(PACKAGE))
from make_template import ACCOUNT, BUCKET, CLUSTER, REGION, TABLE, WORKFLOW
from broker import load
from run_study import aws_environment, study_environment


TRANSIENT_READ_ERRORS = (
    "Read timeout on endpoint URL", "Connect timeout on endpoint URL",
    "Could not connect to the endpoint URL", "Connection was closed before we received a valid response",
)
ARCHIVE_READS = {
    ("stepfunctions", "describe-execution"), ("stepfunctions", "get-execution-history"),
    ("dynamodb", "get-item"), ("dynamodb", "query"), ("ecs", "describe-tasks"),
    ("ecs", "describe-clusters"), ("budgets", "describe-budget"),
}


def retry_read(call, operation):
    for attempt in range(1, 4):
        try:
            return call()
        except RuntimeError as error:
            if attempt == 3 or not any(marker in str(error) for marker in TRANSIENT_READ_ERRORS):
                raise
            print(json.dumps({"status":"WAITING_AFTER_READ_TRANSPORT_ERROR", "operation":operation,
                              "attempt":attempt}),flush=True)
            time.sleep(5*attempt)


def aws(*arguments, env):
    operation=arguments[:2]
    get_exact_version=(operation==("s3api","get-object") and "--version-id" in arguments
                       and "--expected-bucket-owner" in arguments
                       and arguments[arguments.index("--version-id")+1] not in ("", "null"))
    if operation in ARCHIVE_READS or get_exact_version:
        return retry_read(lambda: aws_once(*arguments,env=env)," ".join(operation))
    return aws_once(*arguments,env=env)


def aws_once(*arguments, env):
    result = subprocess.run(["aws", *arguments, "--region", REGION, "--no-cli-pager", "--output", "json"],
                            env=env, text=True, capture_output=True)
    if result.returncode:
        if "ExecutionDoesNotExist" in result.stderr:
            return None
        raise RuntimeError(result.stderr.split(" Go to https:")[0].strip())
    return json.loads(result.stdout) if result.stdout.strip() else {}


def record(path, value):
    raw = (json.dumps(value, indent=2) + "\n").encode()
    if path.exists():
        if path.read_bytes() != raw:
            raise RuntimeError(f"Immutable evidence differs: {path.name}")
    else:
        with path.open("xb") as file:
            file.write(raw)


def get_blob(ref, env, archive):
    version, key = ref["versionId"], ref["key"]
    assert version and version != "null"
    name = sha256((key + "\n" + version).encode()).hexdigest() + ".json"
    target = archive / name
    if target.exists():
        raw = target.read_bytes()
    else:
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp) / "blob"
            receipt = aws("s3api","get-object","--bucket",BUCKET,"--key",key,"--version-id",version,
                          "--expected-bucket-owner",ACCOUNT,str(data),env=env)
            raw = data.read_bytes()
            assert receipt["VersionId"] == version and receipt["ContentLength"] == len(raw)
    assert ref["bytes"] == len(raw) and ref["sha256"] == "sha256:"+sha256(raw).hexdigest()
    if not target.exists():
        with target.open("xb") as file:
            file.write(raw)
    return raw


def archive_run(id, scope, baseline, env):
    run, _ = load(scope,id)
    execution_arn = WORKFLOW.replace(":stateMachine:", ":execution:") + ":" + id
    state = aws("stepfunctions","describe-execution","--execution-arn",execution_arn,env=env)
    if not state or state["status"] == "RUNNING":
        return {"experiment":id,"status":state["status"] if state else "ABSENT"}
    assert state["executionArn"] == execution_arn and state["stateMachineArn"] == WORKFLOW
    root = HERE / "technical/ch4-s7-broker-evidence" / id
    root.mkdir(parents=True,exist_ok=True)
    record(root/"terminal.json",state)
    history = aws("stepfunctions","get-execution-history","--execution-arn",execution_arn,
                  "--no-include-execution-data",env=env)
    record(root/"history.json",history)
    if state["status"] != "SUCCEEDED":
        return {"experiment":id,"status":state["status"],"error":state.get("error")}
    output = json.loads(state["output"])
    assert output["experiment_id"] == id and output["configuration_hash"] == run["configuration_sha256"]
    report = json.loads(get_blob(output["artifact"],env,root))
    assert report["schema_version"] == "chapter4-fixed-study-phases.1"
    assert report["configuration_hash"] == run["configuration_sha256"] and report["experiment_id"] == id
    assert get_blob(report["input"],env,root)
    inventory = aws("dynamodb","query","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read",
                    "--key-condition-expression","pk = :pk AND begins_with(sk, :sk)",
                    "--expression-attribute-values",json.dumps({":pk":{"S":"ADMISSION#"+id},":sk":{"S":"LAUNCH#"}}),
                    "--limit","3",env=env)
    assert not inventory.get("LastEvaluatedKey") and len(inventory["Items"]) == 2
    slots = sorted(inventory["Items"],key=lambda rec:int(rec["partition_index"]["N"]))
    tasks = [slot["task_arn"]["S"] for slot in slots]
    assert report["task_arns"] == tasks
    assert all(slot["status"]["S"] == "STOPPED" and "launch_requested_at" in slot for slot in slots)
    with ThreadPoolExecutor(max_workers=6) as pool:
        ecs_f = pool.submit(aws,"ecs","describe-tasks","--cluster",CLUSTER,"--tasks",*tasks,
                            "--include","TAGS",env=aws_environment())
        capacity_f = pool.submit(aws,"dynamodb","get-item","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read",
                                 "--key",json.dumps({"pk":{"S":"EXECUTION_GLOBAL"},"sk":{"S":"CAPACITY"}}),env=env)
        for future in [pool.submit(get_blob,ref,env,root) for phase in report["phases"] for ref in phase["shards"]]:
            future.result()
        ecs, capacity = ecs_f.result(), capacity_f.result()["Item"]
    plan = {"experiment_id":id,"configuration_hash":run["configuration_sha256"],"mode":run["input"]["treatment"],
            "image_digest":scope["recovery_image"],"expected_work_sha256":run["expected_work_sha256"],
            "task_definition_arn":f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/{scope['recovery_task_definition']}"}
    receipt = {"experiment_id":id,"configuration_hash":run["configuration_sha256"],"workflow_status":state["status"],
               "accepted_callback_count":sum(event["type"]=="TaskSucceeded" for event in history["events"]),
               "capacity_before":int(baseline["capacity"]["active"]),"capacity_after":int(capacity["active"]["N"]),
               "unsettled_launch_intents":[],"launch_ack_task_arns":tasks,"ecs_describe_tasks":ecs,"phases":report["phases"]}
    proof = verify_run(plan,receipt,lambda ref:get_blob(ref,env,root))
    record(root/"ecs-phase-plan.json",plan)
    record(root/"ecs-phase-readback.json",receipt)
    record(root/"proof.json",proof)
    return {"status":"PASS",**proof}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("experiment",nargs="*")
    opts = parser.parse_args()
    frozen = json.loads((PACKAGE/"study-scope.json").read_bytes())
    start = json.loads((HERE/"technical/ch4-broker-v2-live-preflight.json").read_bytes())
    session = study_environment()
    reports = [archive_run(id,frozen,start,session) for id in (opts.experiment or frozen["recovery_ids"])]
    print(json.dumps({"at":datetime.now(timezone.utc).isoformat(),"runs":reports},indent=2))
