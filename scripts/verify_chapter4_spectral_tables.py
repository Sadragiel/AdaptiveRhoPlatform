"""Recompute chapter 4 table summaries from the stored outputs and bound inputs."""
import argparse
from collections import defaultdict
import csv
import hashlib
import io
import json
import math
from pathlib import Path
from statistics import fmean

import numpy as np
import onnxruntime as ort
from scipy.stats import rankdata, spearmanr

RS=(8,16,32)
MODES=("exact","sample_256","sample_1024","refine_256_1024")


def sha(data):
    return "sha256:"+hashlib.sha256(data).hexdigest()


def read(path, expected=None):
    data=path.read_bytes()
    if expected is not None and sha(data)!=expected:
        raise ValueError(f"Artifact digest mismatch for {path}")
    return data


def number_matches(row,key,value):
    if not math.isclose(float(row[key]),float(value),rel_tol=1e-11,abs_tol=1e-12):
        raise ValueError(f"{key} differs from the independent calculation")


def review_model(root):
    labels=root/"exact-labels-main"
    model=root/"chapter4-model-main"
    result=json.loads(read(model/"result.json"))
    label_doc=json.loads(read(labels/"manifest.json",result["binding"]["exact_labels_manifest_sha256"]))
    if result["role"]!="main" or result["counts"]!={"test_contexts":500,"test_groups":1500,"test_candidates":48000}:
        raise ValueError("Unexpected Table 4.3 coverage")
    frozen=json.loads(read(model/"accepted-model.json",result["frozen_sha256"]))
    read(model/"accepted-model.onnx",frozen["onnx_sha256"])
    read(model/"accepted-model.pt",frozen["weights_sha256"])
    for p,digest in result["outputs"].items():
        read(model/p,digest)
    with (model/"test-predictions.csv").open(encoding="utf-8",newline="") as stream:
        predictions=list(csv.DictReader(stream))
        actual={(row["context_id"],int(row["r"]),int(row["ordinal"])):row for row in predictions}
    if len(actual)!=48000 or len(predictions)!=48000:
        raise ValueError("Duplicate or missing TEST prediction")
    expected=48000
    groups={}
    all_contexts={}
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=1
    opts.inter_op_num_threads=1
    ort_session=ort.InferenceSession(str(model/"accepted-model.onnx"),opts,providers=["CPUExecutionProvider"])
    max_delta=0
    for part in label_doc["parts"]:
        raw=read(labels/part["name"],part["sha256"])
        with np.load(io.BytesIO(raw),allow_pickle=False) as block:
            for index,context in zip(block["indices"],block["contexts"],strict=True):
                if context in all_contexts:
                    raise ValueError("Duplicate context or split leakage")
                slot=int(index)//4%10
                split="train" if slot<8 else "validation" if slot==8 else "test"
                if split!=part["split"]:
                    raise ValueError("Context outside its declared split")
                all_contexts[context]=split
            if part["split"]!="test":
                continue
            ids=block["ids"]
            truth=block["labels"]
            steps=block["steps"].reshape(-1,32,4)
            features=block["features"].reshape(-1,8)
            mask=np.tile(np.repeat(np.arange(32)[None,:]<np.array(RS)[:,None],32,axis=0),(len(ids),1)).astype(np.float32)
            scores=ort_session.run(["score"],{"steps":steps,"mask":mask,"context":features})[0].reshape(-1,3,32)
            for i,context in enumerate(block["contexts"]):
                for group,r in enumerate(RS):
                    predicted=[]
                    for ordinal in range(32):
                        row=actual[context,r,ordinal]
                        if row["candidate_id"]!=ids[i,group,ordinal] or float(row["exact_gap"])!=truth[i,group,ordinal]:
                            raise ValueError("Final TEST row differs from packed ground truth")
                        pred=float(row["prediction"])
                        max_delta=max(max_delta,abs(pred-float(scores[i,group,ordinal])))
                        predicted.append(pred)
                    groups[context,r]=(truth[i,group,:],predicted)
    if max_delta>1e-6 or len(groups)*32!=expected or len(all_contexts)!=5000 or len({c for c,r in groups})!=500:
        raise ValueError("Full holdout readback failed")
    with (model/"table-4.3.csv").open(encoding="utf-8",newline="") as stream:
        table=list(csv.DictReader(stream))
    if [row["r"] for row in table]!=["8","16","32","Разом"]:
        raise ValueError("Wrong Table 4.3 row inventory")
    for row in table:
        chosen=[pair for (_,r),pair in groups.items() if row["r"]=="Разом" or row["r"]==str(r)]
        ys=np.asarray([p[0] for p in chosen])
        ps=np.asarray([p[1] for p in chosen])
        hits1=hits4=0
        regrets=[]
        for y,p in zip(ys,ps,strict=True):
            winner=max(range(32),key=lambda i:y[i])
            order=sorted(range(32),key=lambda i:-p[i])
            hits1+=order[0]==winner
            hits4+=winner in order[:4]
            regrets.append(y[winner]-y[order[0]])
        values={"rows":np.size(ys),"groups":len(chosen),"mae":np.mean(np.abs(ys-ps)),
                "rmse":np.sqrt(np.mean((ys-ps)**2)),"spearman":spearmanr(ys.ravel(),ps.ravel()).statistic,
                "top1_matches":hits1,"top4_matches":hits4,"top1_percent":100*hits1/len(chosen),
                "top4_percent":100*hits4/len(chosen),"mean_regret":fmean(regrets)}
        for k,v in values.items():
            number_matches(row,k,v)
    ys=np.asarray([pair[0] for pair in groups.values()])
    ps=np.asarray([pair[1] for pair in groups.values()])
    y_rank,p_rank=rankdata(ys,axis=1),rankdata(ps,axis=1)
    y_rank-=y_rank.mean(axis=1,keepdims=True)
    p_rank-=p_rank.mean(axis=1,keepdims=True)
    denom=np.linalg.norm(y_rank,axis=1)*np.linalg.norm(p_rank,axis=1)
    group_spearman=(y_rank[denom>0]*p_rank[denom>0]).sum(axis=1)/denom[denom>0]
    return {"model_sha256":frozen["onnx_sha256"],"export_replay_max_delta":max_delta,
            "verified_rows":len(actual),"within_group_spearman_median_diagnostic":float(np.median(group_spearman)),
            "within_group_spearman_count":len(group_spearman)}


def review_spectral(root):
    folder=root/"chapter4-spectral-main"
    result=json.loads(read(folder/"result.json"))
    for name,digest in result["output_sha256"].items():
        read(folder/name,digest)
    totals={m:defaultdict(float) for m in MODES}
    encountered=set()
    for p in result["parts"]:
        for group in json.loads(read(folder/p["name"],p["sha256"])):
            key=(group["index"],group["r"])
            if key in encountered:
                raise ValueError("Repeated Table 4.2 group")
            encountered.add(key)
            ids=group["candidate_ids"]
            modes=group["modes"]
            oracle=modes["exact"]["final_scores"]
            if set(oracle)!=set(ids) or any(v is None for v in oracle.values()):
                raise ValueError("Missing exact reference")
            shared={cid for cid in ids if all(modes[m]["final_scores"].get(cid) is not None for m in MODES)}
            winner=max(ids,key=lambda cid:oracle[cid])
            for mode in MODES:
                m=modes[mode]
                row=totals[mode]
                final={cid:v for cid,v in m["final_scores"].items() if v is not None}
                picked=max((cid for cid in ids if cid in final),key=final.__getitem__,default=None)
                if picked!=m["selected_candidate_id"] or m["elapsed_ns"]<0 or m["wall_ns"]<=0:
                    raise ValueError("Selection or timing reference mismatch")
                row["time"]+=m["elapsed_ns"]
                row["wall"]+=m["wall_ns"]
                row["zero_cpu_intervals"]+=m["elapsed_ns"]==0
                row["matches"]+=picked==winner
                row["pairs"]+=len(final)
                row["common"]+=len(shared)
                row["errors"]+=math.fsum(abs(v-oracle[cid]) for cid,v in final.items())
                row["errors_common"]+=math.fsum(abs(final[cid]-oracle[cid]) for cid in shared)
                for level in m["levels"]:
                    row["attempted"]+=len(level)
                    row["usable"]+=sum(v["status"]=="ok" and v["value"] is not None for v in level.values())
    if len(encountered)!=1500 or len({k[0] for k in encountered})!=500:
        raise ValueError("Unexpected Table 4.2 TEST coverage")
    with (folder/"table-4.2.csv").open(encoding="utf-8",newline="") as stream:
        table=list(csv.DictReader(stream))
    if [row["mode"] for row in table]!=list(MODES):
        raise ValueError("Wrong Table 4.2 row inventory")
    for row in table:
        m=totals[row["mode"]]
        if m["time"] <= 0:
            raise ValueError("Nonpositive aggregate CPU time for a mode")
        values={"full_reference_groups":len(encountered),"matches":m["matches"],"paired_candidates":m["pairs"],
                "common_candidates":m["common"],"attempted_candidate_level_evaluations":m["attempted"],"usable":m["usable"],
                "time_percent_of_exact":100*m["time"]/totals["exact"]["time"],"match_percent":100*m["matches"]/len(encountered),
                "usable_percent":100*m["usable"]/m["attempted"]}
        for key,value in (("mae_paired",m["pairs"]),("mae_common",m["common"])):
            if value:
                values[key]=m["errors" if key=="mae_paired" else "errors_common"]/value
            elif row[key]!="":
                raise ValueError("Missing value wrongly represented")
        for k,v in values.items():
            number_matches(row,k,v)
    return {"groups":len(encountered),"max_exact_delta":result["max_exact_delta"],
            "zero_cpu_intervals":{mode:int(row["zero_cpu_intervals"]) for mode,row in totals.items()},
            "wall_time_percent_of_exact":{mode:100*row["wall"]/totals["exact"]["wall"]
                                        for mode,row in totals.items()}}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("phase",choices=("model","spectral"))
    args=parser.parse_args()
    print(json.dumps((review_model if args.phase=="model" else review_spectral)(args.root)))
