"""Independent lineage, pairing, solution and export verification for Table 4.4."""
import argparse
import csv
import hashlib
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

from adaptive_rho.spectral.evaluator import CurveContext, multiply
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, load_input_manifest
from chapter4_exact_labels import COUNTS, RS, read_context, split_for
from chapter4_paired_selection import ATTEMPTS, POLICIES, REPEATS, STAGES, WORK_LIMIT, direct_advance, make_pool, make_starts, search


def verify_trial(row,context,target,answers):
    status,work,restarts,uninformative,answer=(row[k] for k in ("status","work","restarts","uninformative","answer"))
    if not isinstance(work,int) or work<0 or work>WORK_LIMIT or work%3:
        raise ValueError("Invalid transition count")
    if status=="selection_failed":
        if (work,restarts,uninformative,answer)!=(0,0,0,None):
            raise ValueError("Failed selection did not halt the trial")
    elif status=="solved":
        if work<3 or uninformative != restarts:
            raise ValueError("Invalid solved trial count")
        if type(answer) is not int or not 0<=answer<context.q:
            raise ValueError("Invalid solution scalar")
        if answer not in answers:
            if multiply(context.generator,answer,context.p,context.a)!=target:
                raise ValueError("Claimed solution does not satisfy kP=Q")
            answers.add(answer)
    elif status=="restart_limit":
        if answer is not None or restarts!=ATTEMPTS-1 or uninformative!=ATTEMPTS:
            raise ValueError("Invalid restart-limit evidence")
    elif status=="work_limit":
        if answer is not None or WORK_LIMIT-work>=3:
            raise ValueError("Invalid work-limit evidence")
    else:
        raise ValueError("Unknown outcome")


def audit(role,source,result_dir):
    manifest,digest=load_input_manifest(source)
    result=json.loads((result_dir/"result.json").read_bytes())
    n=COUNTS[role]["test"]
    if (result["binding"]["role"]!=role or result["binding"]["dataset_sha256"]!=digest or
            result["rows"]!=n*3*30*5 or result["groups"]!=n*3):
        raise ValueError("Wrong paired candidate lineage")
    entries={e["context_index"]:e for e in manifest["entries"] if split_for(e["context_index"])=="test"}
    for name,expected in result["output_sha256"].items():
        if file_sha256(result_dir/name)!=expected:
            raise ValueError("Summary file digest mismatch")
    for key,part in enumerate(result["parts"]):
        if part["part"]!=key or part["name"]!=f"part-{key:03}.json" or file_sha256(result_dir/part["name"])!=part["sha256"]:
            raise ValueError("Raw file digest mismatch")
    by_context={}
    losses=defaultdict(lambda:defaultdict(dict))
    wall=defaultdict(list)
    counts=defaultdict(Counter)
    total_solved=complete_groups=0
    checked_cohort=set()
    checked_part=[]
    for part in result["parts"]:
        part_contexts=set()
        for g in json.loads((result_dir/part["name"]).read_bytes()):
            index,r=g["context_index"],g["r"]
            if index not in entries or (index,r) in checked_cohort or r not in RS:
                raise ValueError("Unexpected or repeated group")
            checked_cohort.add((index,r))
            part_contexts.add(index)
            if r==8:
                doc,_=read_context(source,entries[index])
                c=CurveContext.from_document(doc)
                target=(int(doc["target"]["x"]),int(doc["target"]["y"]))
                by_context[index]=(doc,c,target,set())
            doc,c,target,answers=by_context[index]
            public={k:v for k,v in doc.items() if k!="validation_scalar"}
            pool=make_pool(public,r)
            pool_sha=hashlib.sha256(canonical_bytes(pool)).hexdigest()
            starts=make_starts(c,target,r)
            if (pool_sha!=g["pool_sha256"] or [v["candidate_id"] for v in pool]!=g["candidate_ids"] or
                g["order"]!=c.q or g["context_id"]!=c.context_id or
                hashlib.sha256(canonical_bytes(starts)).hexdigest()!=g["starts_sha256"] or
                g["source_candidate_file_sha256"]!=entries[index]["candidate_sha256"]):
                raise ValueError("Public candidate pool or paired start schedule differs")
            if role=="qualification":
                if make_pool(public|{"validation_scalar":"changed-do-not-use"},r)!=pool:
                    raise ValueError("Pool generator depends on hidden scalar")
            for method in POLICIES:
                trace=g["decisions"][method]
                if trace["pool_sha256"]!=pool_sha or trace["selection_ns"]!=sum(trace["times"][k] for k in STAGES):
                    raise ValueError("Broken standalone policy binding")
                if trace["choice"] is None:
                    if trace["candidate_id"] is not None or not trace["failure_reason"]:
                        raise ValueError("Missing selection failure reason")
                else:
                    if trace["candidate_id"]!=pool[trace["choice"]]["candidate_id"] or trace["failure_reason"]:
                        raise ValueError("Invalid chosen candidate")
                if method=="hand_authored" and trace["choice"]!=1:
                    raise ValueError("Hand-authored baseline changed")
                if method in ("random","hand_authored") and (trace["times"]["refine_ns"] or trace["times"]["score_ns"]):
                    raise ValueError("Another policy's work was charged to a baseline")
                if method=="neural_only" and trace["times"]["refine_ns"]:
                    raise ValueError("Spectral work charged to neural-only")
                world=g["outcomes"][method]
                if len(world)!=REPEATS:
                    raise ValueError("Wrong paired repeat count")
                wall[method].append(trace["selection_ns"]/1_000_000)
                for row in world:
                    verify_trial(row,c,target,answers)
                    if (row["status"]=="selection_failed")!=(trace["choice"] is None):
                        raise ValueError("Search was not bound to selection status")
                    counts[method][row["status"]]+=1
                    total_solved+=row["status"]=="solved"
                if trace["choice"] is not None and (role=="qualification" or len(checked_cohort)<=12):
                    direct=direct_advance(c,pool[trace["choice"]])
                    got=search(c,target,starts[0],direct)
                    if vars(got)!=world[0]:
                        raise ValueError("Direct affine readback disagrees")
            eligible=[i for i in range(REPEATS) if all(g["outcomes"][p][i]["status"]=="solved" for p in POLICIES)]
            if eligible:
                for policy in POLICIES:
                    losses[policy][index][r]=sum(g["outcomes"][policy][i]["work"] for i in eligible) / len(eligible) / math.sqrt(c.q)
                complete_groups+=len(eligible)
        if sorted(part_contexts)!=part["indices"]:
            raise ValueError("Part's context inventory differs")
        checked_part.extend(part_contexts)
    if len(checked_cohort)!=n*3 or len(set(checked_part))!=n:
        raise ValueError("Incomplete context/r matrix")
    retained=sorted(k for k,v in losses["random"].items() if set(v)==set(RS))
    estimates={p:sum(sum(losses[p][i].values())/3 for i in retained)/len(retained) for p in POLICIES}
    with (result_dir/"table-4.4.csv").open(encoding="utf-8",newline="") as handle:
        table=list(csv.DictReader(handle))
    if [row["policy"] for row in table]!=list(POLICIES):
        raise ValueError("Wrong policy inventory in CSV")
    for row in table:
        method=row["policy"]
        expected={"normalized_work":estimates[method],"relative_reduction_percent":100*(1-estimates[method]/estimates["random"]),
                  "mean_selection_ms":sum(wall[method])/len(wall[method]),"contexts":n,
                  "paired_complete_contexts":len(retained),"paired_complete_trials_before_context_filter":complete_groups,
                  "rows":n*3*30,**counts[method]}
        for name,v in expected.items():
            if not math.isclose(float(row[name]),v,rel_tol=1e-11,abs_tol=1e-11):
                raise ValueError(f"Recomputed {name} differs")
    tex=(result_dir/"table-4.4.tex").read_text(encoding="utf-8").splitlines()
    cells=[line for line in tex if line.endswith("\\\\")]
    if len(cells)!=6 or any(line.count("&")!=3 for line in cells) or tex[-1]!=r"\end{tabular}":
        raise ValueError("Wrong LaTeX shape")
    return {"role":role,"groups":len(checked_cohort),"rows":n*3*30*5,"solved":total_solved,
            "matched_contexts":len(retained),"matched_trials":complete_groups,"result_sha256":file_sha256(result_dir/"result.json")}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role",choices=COUNTS)
    parser.add_argument("source",type=Path)
    parser.add_argument("result",type=Path)
    args=parser.parse_args()
    if args.role=="qualification":
        class C:
            q=11
        for negative in (
            {"status":"solved","work":4,"restarts":0,"uninformative":0,"answer":1},
            {"status":"solved","work":3,"restarts":0,"uninformative":0,"answer":99},
            {"status":"selection_failed","work":3,"restarts":0,"uninformative":0,"answer":None},
        ):
            try:
                verify_trial(negative,C(),None,set())
            except ValueError:
                pass
            else:
                raise ValueError("A corrupted outcome slipped through verification")
    print(json.dumps(audit(args.role,args.source,args.result)))
