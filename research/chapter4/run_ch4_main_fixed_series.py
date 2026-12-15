"""Run the frozen fixed-work series after admission is armed, one workload at a time."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import time

from archive_ch4_broker_qualification import aws, get_blob, record, HERE, PACKAGE
from chapter4_main_order import (MISSING_ECS_EVIDENCE, MISSING_ECS_FIELDS, MISSING_ECS_POLICIES, MISSING_ECS_STATUS,
                                ordered_main_runs, terminal_workflow_for_evidence)
from chapter4_start_preflight import _item, read_main_status, wait_for_headroom, wait_for_watchdog
from ch4_release_binding import broker_arn, qualified
from make_template import CLUSTER, CONTROL, TABLE, WORKFLOW
from reconcile_ch4_worker_failure import archive_known_failure, qualify_archived_failure
from run_study import aws_environment, broker, study_environment
from run_s8_qualification import TERMINAL_FAIL


OUT=HERE/"technical/ch4-main-fixed-aws"


def canonical(value):
    return (json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()


def expired_ecs_observation(ecs, arns, execution, kind, now):
    age=(now-datetime.fromisoformat(execution["stopDate"])).total_seconds()
    missing=ecs.get("failures",[])
    return (kind in MISSING_ECS_POLICIES and age>=3600 and bool(arns) and ecs.get("tasks")==[] and len(missing)==len(arns)
            and {failure.get("arn") for failure in missing if failure.get("reason")=="MISSING"}==set(arns))


def archive(id,row,reference,status,deployment):
    home=OUT/id
    home.mkdir(parents=True,exist_ok=True)
    env=study_environment()
    arn=WORKFLOW.replace(":stateMachine:",":execution:")+":"+id
    execution=aws("stepfunctions","describe-execution","--execution-arn",arn,env=env)
    assert execution["stateMachineArn"]==WORKFLOW and execution["status"]==status
    record(home/"terminal.json",execution)
    history=aws("stepfunctions","get-execution-history","--execution-arn",arn,"--no-include-execution-data",env=env)
    record(home/"history.json",history)
    observed=aws("dynamodb","query","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read",
        "--key-condition-expression","pk = :pk AND begins_with(sk, :sk)",
        "--expression-attribute-values",json.dumps({":pk":{"S":"ADMISSION#"+id},":sk":{"S":"LAUNCH#"}}),env=env)
    record(home/"slots.json",observed)
    arns=[slot["task_arn"]["S"] for slot in observed["Items"] if "task_arn" in slot]
    ecs_record=home/"ecs.json"
    if status=="SUCCEEDED" and ecs_record.is_file():
        # ECS task observations are point-in-time records. Verify the saved roster
        # against durable launch slots and pinned results instead of replacing it.
        ecs=json.loads(ecs_record.read_bytes())
    else:
        ecs=aws("ecs","describe-tasks","--cluster",CLUSTER,"--tasks",*arns,"--include","TAGS",env=aws_environment()) if arns else {}
        record(ecs_record,ecs)
    if status!="SUCCEEDED":
        return {"status":status,"experiment":id,"failure":execution.get("error")}
    assert sum(event["type"]=="TaskSucceeded" for event in history["events"])==1
    result=json.loads(execution["output"])
    payload=json.loads(get_blob(result["artifact"],env,home))
    assert result["experiment_id"]==payload["experiment_id"]==id
    assert result["configuration_hash"]==payload["configuration_hash"]==row["configuration_sha256"]
    assert payload["image_digest"]==deployment["image"]
    assert json.loads(get_blob(payload["input"],env,home))==row["input"]
    assert len(arns)==len(set(arns))==row["workers"]
    assert len(payload["task_arns"])==len(arns) and set(payload["task_arns"])==set(arns)
    assert not observed.get("LastEvaluatedKey") and all(slot["status"]["S"]=="STOPPED" for slot in observed["Items"])
    ecs_expired=expired_ecs_observation(ecs,arns,execution,row["kind"],datetime.now(timezone.utc))
    if ecs_expired:
        events=[event["type"] for event in history["events"]]
        assert events.count("ExecutionStarted")==events.count("ExecutionSucceeded")==1 and "ExecutionRedriven" not in events
        assert _item("EXECUTION_GLOBAL","CAPACITY",env)["active"]==0
    else:
        assert len(ecs["tasks"])==len(arns) and not ecs["failures"]
        assert {task["taskArn"] for task in ecs["tasks"]}==set(arns)
        slots={slot["task_arn"]["S"]:slot for slot in observed["Items"]}
        for task in ecs["tasks"]:
            labels={r["key"]:r["value"] for r in task["tags"]}
            assert task["lastStatus"]=="STOPPED" and task["stopCode"]=="EssentialContainerExited"
            assert task["taskDefinitionArn"]==deployment["worker"] and labels["ExperimentId"]==id
            assert labels["ConfigurationHash"]==row["configuration_sha256"]
            assert task["clusterArn"]==CLUSTER and task["startedBy"]==slots[task["taskArn"]]["token"]["S"]
            assert datetime.fromisoformat(task["executionStoppedAt"])>=datetime.fromisoformat(task["startedAt"])
            assert task["containers"][0]["exitCode"]==0 and task["containers"][0]["imageDigest"]==deployment["image"]
    if row["kind"]=="S6":
        assert payload["schema_version"]=="chapter4-fixed-study-execution.1"
        refs=payload["partitions"]
        assert len(refs)==row["workers"]
    else:
        assert payload["schema_version"]=="chapter4-fixed-study-phases.1"
        phases=payload["phases"]
        mode=row["input"]["treatment"]
        expected=[1,2,1] if mode=="scheduled-1-2-1" else [2,2,2]
        assert [s["phase"] for s in phases]==[0,1,2] and [len(s["shards"]) for s in phases]==expected
        rosters=[[ref["task_arn"] for ref in phase["shards"]] for phase in phases]
        assert {lane[0] for lane in rosters}=={payload["task_arns"][0]}
        assert {arn for roster in rosters for arn in roster}==set(arns)
        refs=[ref for phase in phases for ref in phase["shards"]]
    rows=[]
    for ref in refs:
        data=json.loads(get_blob(ref,env,home))
        assert data["context_id"]==reference["context_id"] and data["paired_seed"]==reference["seed"]
        assert data["input_payload_sha256"]==row["configuration_sha256"] and data["schema"]=="chapter4-cloud-fixed-work-shard.1"
        rows.extend(data["rows"])
    rows.sort(key=lambda r:r[0])
    digest="sha256:"+sha256(canonical(rows)).hexdigest()
    assert len(rows)==64 and [r[0] for r in rows]==list(range(64))
    assert sum(r[1] for r in rows)==payload["total_transitions"]==reference["transitions"]==12288
    assert digest==payload["merged_work_sha256"]==reference["row_hash"]
    proof={"status":"PASS","experiment":id,"block":row["kind"],"paired_binding":row["pair"],"row_sha256":digest,
           "configuration_hash":row["configuration_sha256"],"artifact":result["artifact"],"workers":row["workers"],
           "start":execution["startDate"],"stop":execution["stopDate"],"worker_arns":arns}
    if ecs_expired:
        proof.update(status=MISSING_ECS_STATUS,transitions=12288,capacity=0,ecs_missing_fields=MISSING_ECS_FIELDS,
                     disposition=MISSING_ECS_POLICIES[row["kind"]],
                     evidence={name:"sha256:"+sha256((home/name).read_bytes()).hexdigest() for name in sorted(MISSING_ECS_EVIDENCE)})
    record(home/"verified.json",proof)
    return proof


def main(kind):
    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    refs=json.loads((HERE/"technical/ch4-main-fixed-cloud-reference.json").read_bytes())
    assert refs["status"]=="PASS" and refs["count"]==300
    env=study_environment()
    guard=aws("dynamodb","get-item","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read","--key",
              json.dumps({"pk":{"S":CONTROL},"sk":{"S":"RELEASE"}}),env=env).get("Item",{})
    if not guard:
        raise RuntimeError("Main release gate is closed")
    deployment={"worker":guard["worker"]["S"],"image":guard["image"]["S"],
                "cost_micro_usd":{key:int(value["N"]) for key,value in guard["cost_micro_usd"]["M"].items()}}
    assert len(list(qualified(scope,deployment["worker"],deployment["image"])))==9
    broker_version=broker_arn()
    prior_failed=False
    for id,row in ordered_main_runs(scope,kind):
        def status():
            return read_main_status(broker_version,id)
        dest=OUT/id
        dest.mkdir(parents=True,exist_ok=True)
        proof_file=dest/"verified.json"
        closed=dest/"close-ack.json"
        if closed.exists():
            evidence=json.loads(proof_file.read_bytes())
            receipt=json.loads(closed.read_bytes())
            workflow=terminal_workflow_for_evidence(id,evidence["status"],evidence)
            assert evidence["experiment"]==id
            assert evidence["configuration_hash"]==row["configuration_sha256"]
            assert receipt["experiment"]==id and receipt["active"]=="none" and receipt["workflow"]==workflow
            prior_failed=workflow=="FAILED"
            continue
        current=status()
        if not proof_file.exists():
            if current["workflow"]=="ABSENT":
                if (dest/"start-intent.json").exists() or current["phase"] is not None or current["active"]!="none":
                    raise RuntimeError(f"Existing intent requires read-only reconciliation: {id}")
                budget=wait_for_headroom(row,deployment)
                fresh=status()
                assert fresh["workflow"]=="ABSENT" and fresh["phase"] is None and fresh["active"]=="none"
                record(dest/"start-intent.json",{"at":datetime.now(timezone.utc).isoformat(),"experiment":id,
                    "task_definition":deployment["worker"],"configuration_hash":row["configuration_sha256"],"budget":budget})
                broker(broker_version,{"op":"start","experiment":id,"task_definition":deployment["worker"]})
            for _ in range(125):
                current=status()
                if current["workflow"]!="RUNNING":
                    break
                time.sleep(15)
            assert current["workflow"] in TERMINAL_FAIL|{"SUCCEEDED"}
            ref=refs["unique_pairs"][f"{row['input']['condition']:02d}/{row['input']['repeat']}"]
            if not (current["workflow"]=="FAILED" and qualify_archived_failure(dest)):
                evidence=archive(id,row,ref,current["workflow"],deployment)
            if current["workflow"]!="SUCCEEDED":
                if prior_failed:
                    raise RuntimeError(f"Consecutive failed workflows; terminal evidence archived: {id}")
                evidence=archive_known_failure(dest,row,current,deployment)
        else:
            evidence=json.loads(proof_file.read_bytes())
            assert evidence["experiment"]==id and evidence["configuration_hash"]==row["configuration_sha256"]
        workflow=terminal_workflow_for_evidence(id,evidence["status"],evidence)
        assert current["workflow"]==workflow
        if current["active"]==id:
            fence=dest/"close-intent.json"
            if fence.exists():
                raise RuntimeError(f"Prior close intent requires read-only reconciliation: {id}")
            age=wait_for_watchdog()
            record(fence,{"experiment":id,"status":current,"watchdog_heartbeat_age_s":age})
            broker(broker_version,{"op":"close","experiment":id})
            fresh=status()
            assert fresh["active"]=="none" and fresh["workflow"]==workflow
            record(closed,fresh)
        else:
            assert current["active"]=="none"
            record(closed,current)
        prior_failed=workflow=="FAILED"
        print(json.dumps(evidence),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind",choices=("S6","S7"))
    main(parser.parse_args().kind)
