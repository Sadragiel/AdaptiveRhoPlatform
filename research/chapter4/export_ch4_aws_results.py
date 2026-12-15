"""Build Chapter 4 CSV and LaTeX exports from verified, version-pinned AWS evidence."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
import csv
from datetime import datetime
from decimal import Decimal
from hashlib import sha256
import io
import json
from pathlib import Path
from statistics import mean, stdev

from archive_ch4_broker_qualification import HERE, PACKAGE
from chapter4_main_order import (MISSING_ECS_FIELDS, MISSING_ECS_POLICIES, MISSING_ECS_STATUS, RECONCILED_FAILURE_STATUS,
                                RECONCILED_WORKFLOW_FAILURE, ordered_main_runs, terminal_workflow_for_evidence)


STATUSES=("solved","timeout","work_limit","uninformative","selection_failed","solver_error","infrastructure_failure")
LIMIT=Decimal("0.022")


def read(p):
    return json.loads(p.read_bytes())


def pinned(ref,root):
    version=ref["versionId"]
    assert version and version!="null"
    key=ref["key"]
    name=sha256((key+"\n"+version).encode()).hexdigest()+".json"
    data=(root/name).read_bytes()
    assert len(data)==ref["bytes"] and "sha256:"+sha256(data).hexdigest()==ref["sha256"]
    return json.loads(data)


def seconds(begun,ended):
    delta=datetime.fromisoformat(ended)-datetime.fromisoformat(begun)
    assert delta.total_seconds()>=0
    return Decimal(str(delta.total_seconds()))


def save(path,data):
    if path.exists():
        if path.read_bytes()!=data:
            raise ValueError(f"Existing export differs: {path.name}")
        return
    with path.open("xb") as target:
        target.write(data)


def sheet(root,name,rows):
    assert rows
    buffer=io.StringIO(newline="")
    writer=csv.DictWriter(buffer,fieldnames=rows[0].keys(),lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    save(root/(name+".csv"),buffer.getvalue().encode("utf-8"))


def latex_rows(root,name,rows):
    escape=str.maketrans({"_":r"\_","%":r"\%","&":r"\&","#":r"\#"})
    columns=list(rows[0])
    format_cell=lambda value: ("—" if value is None else str(value)).translate(escape)
    line_end=" "+"\\"*2+"\n"
    header=" & ".join(map(format_cell,columns))+line_end
    body="".join(" & ".join(format_cell(row[k]) for k in columns)+line_end for row in rows)
    text=r"\begin{tabular}{"+"l"+"r"*(len(columns)-1)+"}\n"+r"\hline"+"\n"
    text+=header+r"\hline"+"\n"+body+r"\hline"+"\n"+r"\end{tabular}"+"\n"
    save(root/(name+".tex"),text.encode("utf-8"))


def run_data(id,expected,home):
    kind=expected["kind"]
    row={"experiment_id":id,"series":kind,"condition":expected["input"]["condition"],"repeat":expected["input"]["repeat"],
         "treatment":expected["input"]["treatment"],"pair_sha256":expected["pair"],
         "configuration_sha256":expected["configuration_sha256"],"workflow_status":"pending","verified":False,
         "accepted":False,"ecs_metrics_status":None,"calculation_sha256":None,
         "workflow_error":None,"workflow_failure_context":None,"worker_failure_stage":None,"worker_failure_code":None,
         "workflow_seconds":None,"worker_seconds":None,"overlap_seconds":None,"peak_workers":None,
         "container_peak_memory_bytes":None,"modeled_cost_usd":None,"transitions":None,"dp_hits":None,"solved":None,
         "image_digest":None,"result_s3_key":None,"result_version_id":None,"result_sha256":None,"execution_arn":None}
    terminal=home/"terminal.json"
    if not terminal.exists():
        return row,[]
    execution=read(terminal)
    assert execution["name"]==id
    row.update(workflow_status=execution["status"],execution_arn=execution["executionArn"],
               workflow_error=execution.get("error"))
    if execution.get("stopDate"):
        row["workflow_seconds"]=seconds(execution["startDate"],execution["stopDate"])
    proof=home/"verified.json"
    closed=home/"close-ack.json"
    if not proof.exists() or not closed.exists():
        return row,[]
    verified, receipt=read(proof), read(closed)
    disposition=verified["status"]
    workflow=terminal_workflow_for_evidence(id,disposition,verified)
    assert verified["experiment"]==id
    assert receipt["experiment"]==id and receipt["active"]=="none"
    assert execution["status"]==receipt["workflow"]==workflow
    if disposition==RECONCILED_WORKFLOW_FAILURE:
        assert execution["error"]==verified["error"]=="WorkerFailed" and not execution.get("output")
        assert verified["configuration_hash"]==expected["configuration_sha256"] and verified["paired_binding"]==expected["pair"]
        assert all("sha256:"+sha256((home/name).read_bytes()).hexdigest()==digest for name,digest in verified["evidence"].items())
        row.update(accepted=True,ecs_metrics_status="observed_on_failed_run",image_digest=verified["image_digest"],
                   workflow_failure_context=verified["workflow_failure_context"])
        return row,[]
    if disposition==RECONCILED_FAILURE_STATUS:
        assert kind in ("S6","S7") and execution["error"]==verified["error"]=="WorkerFailed"
        assert verified["configuration_hash"]==expected["configuration_sha256"]
        assert verified["paired_binding"]==expected["pair"] and not execution.get("output")
        if verified.get("failure_policy"):
            evidence=verified["evidence"]
            assert set(evidence)=={"terminal.json","history.json","slots.json","ecs.json","failed-worker-cloudwatch.json"}
            assert all("sha256:"+sha256((home/name).read_bytes()).hexdigest()==digest for name,digest in evidence.items())
        row.update(accepted=True,ecs_metrics_status="observed_on_failed_run",image_digest=verified["image_digest"],
                   worker_failure_stage=verified["worker_failure_stage"],worker_failure_code=verified["worker_failure_code"])
        return row,[]
    artifact=json.loads(execution["output"])["artifact"]
    assert artifact==verified["result" if kind=="S8" else "artifact"]
    result=pinned(artifact,home)
    assert result["experiment_id"]==id and result["configuration_hash"]==expected["configuration_sha256"]
    row.update(accepted=True,image_digest=result["image_digest"],result_s3_key=artifact["key"],
               result_version_id=artifact["versionId"],result_sha256=artifact["sha256"])
    if disposition==MISSING_ECS_STATUS:
        assert verified["configuration_hash"]==expected["configuration_sha256"]
        assert verified["paired_binding"]==expected["pair"]
        assert verified["row_sha256"]==result["merged_work_sha256"]
        assert verified["transitions"]==result["total_transitions"]==12288
        assert verified["ecs_missing_fields"]==MISSING_ECS_FIELDS
        if verified["disposition"]==MISSING_ECS_POLICIES.get(kind):
            assert all("sha256:"+sha256((home/name).read_bytes()).hexdigest()==digest for name,digest in verified["evidence"].items())
        assert kind in MISSING_ECS_POLICIES
        refs=result["partitions"] if kind=="S6" else [shard for phase in result["phases"] for shard in phase["shards"]]
        shards=[pinned(ref,home) for ref in refs]
        fixed=sorted((part for shard in shards for part in shard["rows"]),key=lambda part:part[0])
        canonical=(json.dumps(fixed,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()
        assert [part[0] for part in fixed]==list(range(64))
        assert sum(part[1] for part in fixed)==12288
        assert "sha256:"+sha256(canonical).hexdigest()==verified["row_sha256"]
        row.update(ecs_metrics_status="missing",calculation_sha256=verified["row_sha256"],
                   transitions=12288,dp_hits=sum(len(batch) for part in fixed for batch in part[3]))
        return row,[]
    observations=read(home/("ecs-readback.json" if kind=="S8" else "ecs.json"))
    assert not observations["failures"]
    ecs=observations["tasks"]
    intervals=sorted((task["startedAt"],task["executionStoppedAt"]) for task in ecs)
    assert len(intervals)==expected["workers"]
    worker_total=sum((seconds(a,b) for a,b in intervals),Decimal(0))
    overlap=Decimal(0)
    if len(intervals)==2:
        left=max(datetime.fromisoformat(pair[0]) for pair in intervals)
        right=min(datetime.fromisoformat(pair[1]) for pair in intervals)
        overlap=max(Decimal(0),Decimal(str((right-left).total_seconds())))
    row.update(verified=True,ecs_metrics_status="verified",worker_seconds=worker_total,
         overlap_seconds=overlap,peak_workers=1+(overlap>0),
         modeled_cost_usd=Decimal("0.002")+Decimal("0.00005")*worker_total,
         calculation_sha256=result.get("merged_work_sha256"))
    shards=result["partitions"] if kind=="S6" else [shard for phase in result["phases"] for shard in phase["shards"]]
    detail=[]
    fixed=[]
    for shard in shards:
        ref=shard["artifact"] if kind=="S8" else shard
        content=pinned(ref,home)
        if kind!="S8":
            fixed.extend(content["rows"])
            continue
        for task in content["tasks"]:
            assert task["status"] in STATUSES
            detail.append({"experiment_id":id,"context_id":task["context_id"],"phase":content["phase"],"lane":content["lane"],
                **{key:task[key] for key in ("status","answer","transitions","dp_hits","selection_ns","search_ns","policy_sha256")},
                "configuration_sha256":row["configuration_sha256"],"shard_s3_key":ref["key"],"shard_version_id":ref["versionId"],
                "shard_sha256":ref["sha256"],"result_version_id":row["result_version_id"]})
    if kind=="S8":
        assert len(detail)==len({item["context_id"] for item in detail})==64
        row.update(transitions=sum(d["transitions"] for d in detail),dp_hits=sum(d["dp_hits"] for d in detail),
                   solved=sum(d["status"]=="solved" for d in detail))
    else:
        assert len(fixed)==64 and sum(part[1] for part in fixed)==12288==result["total_transitions"]
        row.update(transitions=12288,dp_hits=sum(len(batch) for part in fixed for batch in part[3]))
    return row,detail


def summarize(runs,tasks):
    totals=defaultdict(Counter)
    for r in tasks:
        totals[r["experiment_id"]][r["status"]]+=1
    group=defaultdict(list)
    pairs=defaultdict(list)
    for r in runs:
        group[r["series"],r["treatment"]].append(r)
        pairs[r["series"],r["pair_sha256"]].append(r)
    accepted={k for k,rows in pairs.items() if len(rows)==(6 if k[0]=="S8" else 2) and all(r["verified"] for r in rows)}
    tables={n:[] for n in ("4.9","4.10","4.11","4.12")}
    for (kind,treatment),cohort in group.items():
        eligible=[r for r in cohort if (kind,r["pair_sha256"]) in accepted]
        windows=[r["workflow_seconds"] for r in eligible]
        span=mean(windows) if windows else None
        common={"configuration":treatment,"planned":len(cohort),"verified":sum(r["verified"] for r in cohort),
                "missing_ecs_measurements":sum(r["ecs_metrics_status"]=="missing" for r in cohort),
                "terminal_failures":sum(r["accepted"] and r["workflow_status"]=="FAILED" for r in cohort),
                "complete_pairs_or_blocks":len(eligible)}
        if kind=="S6":
            tables["4.9"].append(common|{"workers":int(treatment[-1]),"mean_workflow_s":span,
                 "sample_sd_s":stdev(windows) if len(windows)>1 else None,"transitions_per_run":12288})
        elif kind=="S7":
            tables["4.10"].append(common|{"mean_workflow_s":span,
                "mean_worker_s":mean(r["worker_seconds"] for r in eligible) if eligible else None,
                "mean_dp_hits":mean(r["dp_hits"] for r in eligible) if eligible else None,
                "mean_modeled_usd":mean(r["modeled_cost_usd"] for r in eligible) if eligible else None})
        else:
            counts=sum((totals[r["experiment_id"]] for r in eligible),Counter())
            tables["4.11"].append(common|{"mean_workflow_s":span,"task_slots":64*len(eligible),
                 "fully_solved_packs":sum(r["solved"]==64 for r in eligible),"container_peak_rss_bytes":None,
                 **{key:counts[key] for key in STATUSES}})
            within=[r for r in eligible if r["modeled_cost_usd"]<=LIMIT]
            tables["4.12"].append(common|{"threshold_usd":LIMIT,
                "mean_modeled_usd":mean(r["modeled_cost_usd"] for r in eligible) if eligible else None,
                "packs_within_model_threshold":len(within),"fully_solved_within":sum(r["solved"]==64 for r in within),
                "actual_aws_usd_allocated_per_pack":None})
    scaling=tables["4.9"]
    if scaling:
        base=next(r["mean_workflow_s"] for r in scaling if r["workers"]==1)
        for r in scaling:
            speedup=base/r["mean_workflow_s"] if base is not None and r["mean_workflow_s"] else None
            r.update(speedup=speedup,efficiency_percent=100*speedup/r["workers"] if speedup is not None else None)
    return tables


def main(destination,final):
    scope=read(PACKAGE/"study-scope.json")
    rows,tasks,sources=[],[],{}
    for series in ("S6","S7","S8"):
        root=HERE/"technical"/("ch4-main-s8-aws" if series=="S8" else "ch4-main-fixed-aws")
        for id,binding in ordered_main_runs(scope,series):
            run,detail=run_data(id,binding,root/id)
            rows.append(run)
            tasks.extend(detail)
            if run["accepted"]:
                sources[id]=root/id
    assert len(rows)==3000
    n=sum(r["verified"] for r in rows)
    accepted=sum(r["accepted"] for r in rows)
    if final and accepted!=len(rows):
        raise RuntimeError(f"Full AWS export still requires {len(rows)-accepted} reconciled main observations")
    if final and len(tasks)!=1800*64:
        raise RuntimeError("Incomplete S8 task inventory")
    destination.mkdir(parents=True,exist_ok=True)
    sheet(destination,"runs",rows)
    if tasks:
        sheet(destination,"s8-task-outcomes",tasks)
    tables=summarize(rows,tasks)
    for number,data in tables.items():
        sheet(destination,"table-"+number,data)
        latex_rows(destination,"table-"+number,data)
    if final:
        from render_ch4_aws_report import publish
        publish(HERE,destination,rows,tables,sources)
    print(json.dumps({"planned":len(rows),"accepted":accepted,"verified":n,"version_pinned_task_records":len(tasks)}))


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("destination",type=Path)
    parser.add_argument("--final",action="store_true")
    args=parser.parse_args()
    main(args.destination.resolve(),args.final)
