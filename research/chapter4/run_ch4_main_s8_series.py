"""Execute the frozen main S8 series through the released Chapter 4 broker."""
from argparse import ArgumentParser
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import time

from archive_ch4_broker_qualification import HERE, PACKAGE, aws, record
from chapter4_main_order import ordered_main_runs
from chapter4_start_preflight import read_main_status, wait_for_headroom, wait_for_watchdog
from ch4_release_binding import broker_arn, qualified
from make_template import CONTROL, TABLE
from run_s8_qualification import TERMINAL_FAIL, read_exact_qualification
from run_study import broker, study_environment


def main(repository):
    sys.path[:0]=[str(repository/"scripts"),str(repository/"python")]
    from verify_chapter4_local_series import reference_mul

    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    gate=aws("dynamodb","get-item","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read","--key",
        json.dumps({"pk":{"S":CONTROL},"sk":{"S":"RELEASE"}}),env=study_environment()).get("Item")
    if not gate:
        raise RuntimeError("Main release gate is closed")
    worker, image=gate["worker"]["S"],gate["image"]["S"]
    funding={"cost_micro_usd":{key:int(value["N"]) for key,value in gate["cost_micro_usd"]["M"].items()}}
    assert len(list(qualified(scope,worker,image)))==9
    broker_version=broker_arn()
    root=HERE/"technical/ch4-main-s8-aws"
    for id,row in ordered_main_runs(scope,"S8"):
        directory=root/id
        directory.mkdir(parents=True,exist_ok=True)
        def status():
            return read_main_status(broker_version,id)
        proof=directory/"verified.json"
        closed=directory/"close-ack.json"
        if closed.exists():
            evidence=json.loads(proof.read_bytes())
            receipt=json.loads(closed.read_bytes())
            assert evidence["status"]=="PASS" and evidence["experiment"]==id and evidence["image"]==image
            assert receipt["experiment"]==id and receipt["active"]=="none" and receipt["workflow"]=="SUCCEEDED"
            continue
        current=status()
        if proof.exists():
            evidence=json.loads(proof.read_bytes())
            assert evidence["status"]=="PASS" and evidence["experiment"]==id
            assert evidence["image"]==image and current["workflow"]=="SUCCEEDED"
        else:
            intent=directory/"start-intent.json"
            if current["workflow"]=="ABSENT":
                if intent.exists() or current["phase"] is not None or current["active"]!="none":
                    raise RuntimeError(f"Existing start intent requires read-only reconciliation: {id}")
                budget=wait_for_headroom(row,funding)
                fresh=status()
                assert fresh["workflow"]=="ABSENT" and fresh["phase"] is None and fresh["active"]=="none"
                record(intent,{"at":datetime.now(timezone.utc).isoformat(),"experiment":id,
                    "configuration_hash":row["configuration_sha256"],"worker":worker,"image":image,"budget":budget})
                broker(broker_version,{"op":"start","experiment":id,"task_definition":worker})
            for _ in range(125):
                current=status()
                if current["workflow"]!="RUNNING":
                    break
                time.sleep(15)
            if current["workflow"] not in TERMINAL_FAIL|{"SUCCEEDED"}:
                raise RuntimeError(f"Workflow needs read-only reconciliation: {id}")
            evidence=read_exact_qualification(row,id,worker,image,current["workflow"],reference_mul,root)
            if evidence["status"]!="PASS":
                raise RuntimeError(f"Terminal infrastructure failure archived: {id}")
        if current["active"]==id:
            fence=directory/"close-intent.json"
            if fence.exists():
                raise RuntimeError(f"Existing close intent requires read-only reconciliation: {id}")
            age=wait_for_watchdog()
            record(fence,{"at":datetime.now(timezone.utc).isoformat(),"experiment":id,"status":current,
                          "watchdog_heartbeat_age_s":age})
            broker(broker_version,{"op":"close","experiment":id})
            fresh=status()
            assert fresh["active"]=="none" and fresh["workflow"]=="SUCCEEDED"
            record(closed,fresh)
        else:
            assert current["active"]=="none"
            record(closed,current)
        print(json.dumps(evidence),flush=True)


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("repo",type=Path)
    main(parser.parse_args().repo.resolve())
