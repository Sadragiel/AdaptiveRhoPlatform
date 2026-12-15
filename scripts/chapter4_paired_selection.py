"""Standalone five-policy timing and paired, bounded Chapter 4.4 trials."""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
import csv
from dataclasses import asdict, dataclass
import hashlib
import io
import json
import math
from pathlib import Path
from statistics import fmean
import time

import numpy as np
import onnxruntime as ort

from adaptive_rho.selection.selector import hard_validate, normalize, tensors
from adaptive_rho.spectral.evaluator import CurveContext, add, candidate_increments, multiply, sampled_evaluate, shared_sample, subgroup_states, tag
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, derive_seed, file_sha256, load_input_manifest
from chapter4_exact_labels import COUNTS, RS, read_context, split_for

POLICIES=("random","hand_authored","neural_only","sampled","multi_criteria")
NAMES=("Випадкова","Задана вручну","Нейромережева","Вибіркова","Багатокритеріальна")
ROOT_SEED=20261207044
REPEATS=30
WORK_LIMIT=65536
ATTEMPTS=5
WEIGHTS={"spectral":.45,"entropy":.10,"short_cycle":.15,"arithmetic":.10,"uncertainty":.10,"probe":.10}
STATUS=("solved","selection_failed","work_limit","restart_limit")
STAGES=("pool_ns","score_ns","refine_ns","probe_decision_ns")
_SESSION=None


@dataclass(frozen=True)
class Search:
    status: str
    work: int
    restarts: int
    uninformative: int
    answer: int|None


def initialize(model):
    global _SESSION
    options=ort.SessionOptions()
    options.intra_op_num_threads=1
    options.inter_op_num_threads=1
    _SESSION=ort.InferenceSession(str(model),sess_options=options,providers=["CPUExecutionProvider"])


def eligible(result):
    return result["status"] in ("ok","partial_failure")


def seed(context,r,*parts):
    return derive_seed(ROOT_SEED,context.context_id,r,*parts)


def sample(context,pool,r,indices,size):
    plans=[shared_sample(context,r,size,seed(context,r,"sample",size,i)) for i in range(3)]
    return {i:sampled_evaluate(context,candidate_increments(pool[i]),r,plans,1e-10) for i in indices}


def probe(context,candidate):
    steps=candidate_increments(candidate)
    results=[]
    for repeat in range(3):
        start=seed(context,candidate["r"],candidate["candidate_id"],"probe",repeat)%context.q
        current=multiply(context.generator,start,context.p,context.a)
        visited=set()
        for _ in range(256):
            if current in visited:
                break
            visited.add(current)
            current=add(current,steps[tag(current,candidate["r"])],context.p,context.a)
        results.append(len(visited)/256)
    return fmean(results)


def make_pool(document,r):
    """A shared frozen design generated from public points, not a known answer."""
    context=CurveContext.from_document(document)
    q=context.q
    target=int(document["target"]["x"]),int(document["target"]["y"])
    def multiples(point):
        result=[None]
        for _ in range(1,q):
            result.append(add(result[-1],point,context.p,context.a))
        if add(result[-1],point,context.p,context.a) is not None:
            raise ValueError("Public point outside the declared order")
        return result
    gp,tq=multiples(context.generator),multiples(target)
    pool=[]
    for ordinal in range(32):
        family="random" if ordinal%2==0 else "structured"
        rng=np.random.Generator(np.random.PCG64(seed(context,r,"public-pool-v1",ordinal)))
        salt=int(rng.integers(0,q))
        coefficients=rng.integers(0,q,size=(r,2))
        repair=np.random.Generator(np.random.PCG64(seed(context,r,"public-pool-repairs",ordinal)))
        seen=set()
        increments=[]
        for j in range(r):
            if family=="random":
                alpha,beta=map(int,coefficients[j])
            else:
                alpha=(j+1+salt)%q
                beta=((j+1)**2+2*salt)%q
            for _ in range(4096):
                point=add(gp[alpha],tq[beta],context.p,context.a)
                if point is not None and point[0] not in seen:
                    seen.add(point[0])
                    increments.append({"alpha":str(alpha),"beta":str(beta),"x":str(point[0]),"y":str(point[1])})
                    break
                alpha,beta=map(int,repair.integers(0,q,size=2))
            else:
                raise ValueError("Unable to construct a valid public increment table")
        # Prevent a degenerate rank-one coefficient table without looking at walk outcomes.
        a0,b0=int(increments[0]["alpha"]),int(increments[0]["beta"])
        if all((a0*int(row["beta"])-b0*int(row["alpha"]))%q==0 for row in increments[1:]):
            raise ValueError("A public table has rank-one coefficient pairs")
        pool.append({"schema_version":"1.0.0","validation_status":"valid",
                     "context_id":context.context_id,"curve_id":document["curve_id"],
                     "subgroup_id":document["subgroup_id"],"r":r,"family":family,
                     "candidate_id":f"{context.context_id}-r{r:02}-pub-{ordinal:02}","steps":increments})
    return pool


def score_model(document,pool):
    data,mask,features=tensors(document,pool)
    values=_SESSION.run(["score"],{"steps":np.ascontiguousarray(data[:,:32]),
                                 "mask":np.ascontiguousarray(mask[:,:32]),"context":features})[0]
    if values.shape!=(32,) or not np.isfinite(values).all():
        raise ValueError("Model returned invalid scores")
    return values


def pick(pool_doc,r,policy):
    start=time.perf_counter_ns()
    pool=make_pool(pool_doc,r)
    for candidate in pool:
        hard_validate(pool_doc,candidate,(r,))
    context=CurveContext.from_document(pool_doc)
    pool_ns=time.perf_counter_ns()-start
    score_ns=refine_ns=0
    predictions=latest=first=refined=None
    shortlist=[]
    reason=None
    if policy in ("neural_only","sampled","multi_criteria"):
        start=time.perf_counter_ns()
        predictions=score_model(pool_doc,pool)
        if policy in ("sampled","multi_criteria"):
            ordered=sorted(range(32),key=lambda i:(-predictions[i],i))
            shortlist=[i for i in ordered if predictions[i]>=float(predictions[ordered[3]])-1e-6]
        score_ns=time.perf_counter_ns()-start
    if policy in ("sampled","multi_criteria"):
        start=time.perf_counter_ns()
        first=sample(context,pool,r,range(32),256)
        promotion=[i for i in shortlist if eligible(first[i])]
        refined=sample(context,pool,r,promotion,1024) if promotion else {}
        latest=first|refined
        if not promotion:
            reason="no_usable_shortlist_at_256"
        elif not any(eligible(v) for v in refined.values()):
            reason="no_usable_refined_candidate"
        refine_ns=time.perf_counter_ns()-start
    start=time.perf_counter_ns()
    choice=None
    components={}
    if policy=="random":
        choice=int(np.random.Generator(np.random.PCG64(seed(context,r,"random-policy"))).integers(0,len(pool)))
    elif policy=="hand_authored":
        if pool[1]["family"]!="structured":
            raise ValueError("The frozen hand-authored candidate is absent")
        choice=1
    elif policy=="neural_only":
        choice=int(np.argmax(predictions))
    elif policy=="sampled" and reason is None:
        choice=max((i for i in range(32) if eligible(latest[i])),key=lambda i:latest[i]["sampled_spectral_gap_mean"])
    elif policy=="multi_criteria" and reason is None:
        rows=[]
        for i in sorted(refined):
            obj=refined[i]
            if not eligible(obj):
                continue
            detail=obj["repeat_estimates"]
            rows.append({"candidate_id":pool[i]["candidate_id"],"index":i,
                         "spectral":obj["sampled_spectral_gap_mean"],
                         "entropy":fmean(x["normalized_row_entropy"] for x in detail),
                         "short_cycle":fmean(sum(x[f"short_return_probability_{k}"] for k in (1,2,3)) for x in detail),
                         "arithmetic":r/64,"uncertainty":obj["sampled_spectral_gap_ci95_half_width"],
                         "probe":probe(context,pool[i])})
        scaled={key:normalize(rows,key) for key in WEIGHTS}
        signs={"spectral":1,"entropy":1,"short_cycle":-1,"arithmetic":-1,"uncertainty":-1,"probe":1}
        for row in rows:
            i=row["index"]
            cid=row["candidate_id"]
            components[str(i)]={
                "raw":{key:row[key] for key in WEIGHTS},
                "normalized":{key:scaled[key][cid] for key in WEIGHTS},
                "score":sum(signs[key]*WEIGHTS[key]*scaled[key][cid] for key in WEIGHTS)}
        choice=max((row["index"] for row in rows),key=lambda i:components[str(i)]["score"])
    decision_ns=time.perf_counter_ns()-start
    if choice is None and not reason:
        raise ValueError("Policy produced no defined decision")
    times={"pool_ns":pool_ns,"score_ns":score_ns,"refine_ns":refine_ns,"probe_decision_ns":decision_ns}
    trace={"choice":choice,"candidate_id":pool[choice]["candidate_id"] if choice is not None else None,
           "failure_reason":reason,"times":times,"selection_ns":sum(times.values()),"shortlist":shortlist,
           "refined_ordinals":list(refined) if refined else [],"components":components}
    if latest is not None:
        trace["last_spectral"]={str(i):{"status":value["status"],"gap":value.get("sampled_spectral_gap_mean"),
                              "last_level":1024 if i in refined else 256} for i,value in latest.items()}
    return pool,choice,trace


def make_starts(context,target,r):
    schedule=[]
    for repeat in range(REPEATS):
        row=[]
        for restart in range(ATTEMPTS):
            material=seed(context,r,"paired-start",repeat,restart)
            a=material%context.q
            b=(material//context.q)%context.q
            if a==0 and b==0:
                a=1
            p=add(multiply(context.generator,a,context.p,context.a),multiply(target,b,context.p,context.a),context.p,context.a)
            row.append((p,a,b))
        schedule.append(row)
    return schedule


def search(context,target,starts,advance,limit=WORK_LIMIT):
    work=uninformative=0
    for attempt,start in enumerate(starts):
        if limit-work<3:
            return Search("work_limit",work,attempt,uninformative,None)
        slow=advance(start)
        fast=advance(advance(start))
        work+=3
        while slow[0]!=fast[0]:
            if limit-work<3:
                return Search("work_limit",work,attempt,uninformative,None)
            slow=advance(slow)
            fast=advance(advance(fast))
            work+=3
        den=(fast[2]-slow[2])%context.q
        if den:
            answer=(slow[1]-fast[1])*pow(den,-1,context.q)%context.q
            if multiply(context.generator,answer,context.p,context.a)==target:
                return Search("solved",work,attempt,uninformative,answer)
            raise ValueError("Collision produced an invalid public equation")
        uninformative+=1
    return Search("restart_limit",work,len(starts)-1,uninformative,None)


def direct_advance(context,candidate):
    steps=tuple((p,int(v["alpha"]),int(v["beta"]))
                for p,v in zip(candidate_increments(candidate),candidate["steps"],strict=True))
    def advance(state):
        point,a,b=state
        inc,da,db=steps[tag(point,candidate["r"])]
        return add(point,inc,context.p,context.a),a+da,b+db
    return advance


def indexed_advance(context,candidate,index,tags):
    steps=tuple((index[p],int(v["alpha"]),int(v["beta"]))
                for p,v in zip(candidate_increments(candidate),candidate["steps"],strict=True))
    transition=[((i+steps[t][0])%context.q,steps[t][1],steps[t][2]) for i,t in enumerate(tags)]
    def advance(state):
        slot,a,b=state
        new,da,db=transition[slot]
        return new,a+da,b+db
    return advance


def run_context(source,entry,predictions,role):
    document,rows=read_context(source,entry)
    del document["validation_scalar"]
    context=CurveContext.from_document(document)
    target=int(document["target"]["x"]),int(document["target"]["y"])
    points=subgroup_states(context)
    index={p:i for i,p in enumerate(points)}
    if len(index)!=context.q:
        raise ValueError("Subgroup index is not bijective")
    tags32=[tag(point,32) for point in points]
    groups=[]
    for g,r in enumerate(RS):
        frozen_pool=[v for v in rows if v["r"]==r]
        expected=predictions[r]
        if list(expected)!=[v["candidate_id"] for v in frozen_pool] or max(
                abs(score_model(document,frozen_pool)-np.array(list(expected.values()))))>1e-6:
            raise ValueError("Prediction inventory differs from input pool")
        starts=make_starts(context,target,r)
        indexed_starts=[[(index[p],a,b) for p,a,b in row] for row in starts]
        tags=[t%r for t in tags32]
        decisions={}
        outcomes={}
        parity=0
        digest=None
        rotate=(entry["context_index"]+g)%len(POLICIES)
        for policy in POLICIES[rotate:]+POLICIES[:rotate]:
            pool,choice,trace=pick(document,r,policy)
            current_digest=hashlib.sha256(canonical_bytes(pool)).hexdigest()
            digest=digest or current_digest
            if current_digest!=digest:
                raise ValueError("Standalone policies did not use the same pool")
            trace["pool_sha256"]=current_digest
            decisions[policy]=trace
            if choice is None:
                results=[Search("selection_failed",0,0,0,None)]*REPEATS
            else:
                cand=pool[choice]
                fast=indexed_advance(context,cand,index,tags)
                results=[search(context,target,start,fast) for start in indexed_starts]
                if role=="qualification":
                    direct=direct_advance(context,cand)
                    expected_results=[search(context,target,start,direct) for start in starts]
                    # Also exercise budget-limited outcomes and independently trace positions.
                    for i in range(REPEATS):
                        if expected_results[i]!=results[i] or search(context,target,starts[i],direct,3)!=search(context,target,indexed_starts[i],fast,3):
                            raise ValueError("Indexed/affine outcome, solution or work counter mismatch")
                    parity+=REPEATS
            outcomes[policy]=[asdict(item) for item in results]
        groups.append({"context_index":entry["context_index"],"context_id":context.context_id,"r":r,
                       "order":context.q,"candidate_ids":[v["candidate_id"] for v in pool],
                       "source_candidate_file_sha256":entry["candidate_sha256"],
                       "pool_sha256":digest,"starts_sha256":hashlib.sha256(canonical_bytes(starts)).hexdigest(),
                       "decisions":decisions,"outcomes":outcomes,"qualification_parity":parity})
    return groups


def part_job(source,output,binding,part,entries,predictions,role):
    groups=[group for entry,pred in zip(entries,predictions,strict=True) for group in run_context(source,entry,pred,role)]
    p=output/f"part-{part:03}.json"
    atomic_write(p,canonical_bytes(groups))
    receipt={"binding":binding,"part":part,"name":p.name,"sha256":file_sha256(p),
             "indices":[e["context_index"] for e in entries],"groups":len(groups),
             "qualification_parity":sum(g["qualification_parity"] for g in groups)}
    atomic_write(output/f"part-{part:03}.receipt.json",canonical_bytes(receipt))
    return receipt


def load_predictions(model,source_digest,role):
    proof=json.loads((model/"result.json").read_bytes())
    frozen=json.loads((model/"accepted-model.json").read_bytes())
    input_model=model/"accepted-model.onnx"
    n=COUNTS[role]["test"]
    target_path=model/"test-predictions.csv"
    if (proof["role"]!=role or frozen["binding"]!=proof["binding"] or
            file_sha256(model/"accepted-model.json")!=proof["frozen_sha256"] or
            file_sha256(input_model)!=frozen["onnx_sha256"] or
            proof["counts"]!={"test_contexts":n,"test_groups":3*n,"test_candidates":96*n} or
            file_sha256(target_path)!=proof["outputs"]["test-predictions.csv"]):
        raise ValueError("Model or prediction proof is invalid")
    root=model.parent/f"exact-labels-{role}"/"manifest.json"
    if (file_sha256(root)!=frozen["binding"]["exact_labels_manifest_sha256"] or
            json.loads(root.read_bytes())["binding"]["source_sha256"]!=source_digest):
        raise ValueError("Model training and paired dataset lineage mismatch")
    predictions={}
    with target_path.open(encoding="utf-8",newline="") as stream:
        for record in csv.DictReader(stream):
            idx=int(record["context_id"].split("-")[-1])
            values=predictions.setdefault(idx,{}).setdefault(int(record["r"]),{})
            if record["candidate_id"] in values or int(record["ordinal"])!=len(values):
                raise ValueError("Duplicate or unordered held-out prediction")
            values[record["candidate_id"]]=float(record["prediction"])
    if (len(predictions)!=n or any(set(row)!=set(RS) or any(len(v)!=32 or not all(math.isfinite(x) for x in v.values())
                   for v in row.values()) for row in predictions.values())):
        raise ValueError("Incomplete held-out predictions")
    return input_model,predictions


def summarize(groups):
    by_context={}
    work={p:{} for p in POLICIES}
    times={p:[] for p in POLICIES}
    counts={p:Counter() for p in POLICIES}
    paired_trials=0
    for group in groups:
        id_key=group["context_index"]
        r=group["r"]
        q=group["order"]
        if r in by_context.setdefault(id_key,set()):
            raise ValueError("Duplicate context/r group")
        by_context[id_key].add(r)
        if any(len(group["outcomes"][p])!=REPEATS for p in POLICIES):
            raise ValueError("Truncated paired trial")
        for p in POLICIES:
            trace=group["decisions"][p]
            if trace["selection_ns"]!=sum(trace["times"][k] for k in STAGES) or trace["selection_ns"]<=0:
                raise ValueError("Invalid isolated timing")
            times[p].append(trace["selection_ns"]/1e6)
            for result in group["outcomes"][p]:
                status=result["status"]
                if (status not in STATUS or not 0<=result["work"]<=WORK_LIMIT or
                        (status=="solved")!=(result["answer"] is not None) or
                        (status=="selection_failed")!=(trace["choice"] is None)):
                    raise ValueError("Invalid trial or selection status")
                counts[p][status]+=1
        complete=[rep for rep in zip(*(group["outcomes"][p] for p in POLICIES),strict=True)
                  if all(x["status"]=="solved" for x in rep)]
        paired_trials+=len(complete)
        if complete:
            for i,p in enumerate(POLICIES):
                work[p].setdefault(id_key,{})[r]=fmean(rep[i]["work"]/math.sqrt(q) for rep in complete)
    if any(k!=set(RS) for k in by_context.values()):
        raise ValueError("Paired r coverage mismatch")
    retained=sorted(key for key,values in work["random"].items() if set(values)==set(RS))
    if not retained:
        raise ValueError("No complete matched contexts")
    means={p:fmean(fmean(work[p][key].values()) for key in retained) for p in POLICIES}
    base=means["random"]
    table=[]
    for p in POLICIES:
        table.append({"policy":p,"normalized_work":means[p],"relative_reduction_percent":100*(base-means[p])/base,
                      "mean_selection_ms":fmean(times[p]),"contexts":len(by_context),"paired_complete_contexts":len(retained),
                      "paired_complete_trials_before_context_filter":paired_trials,"rows":sum(counts[p].values()),
                      **{kind:counts[p][kind] for kind in STATUS}})
    return table


def render(output,table):
    csv_stream=io.StringIO(newline="")
    writer=csv.DictWriter(csv_stream,fieldnames=list(table[0]))
    writer.writeheader()
    writer.writerows(table)
    atomic_write(output/"table-4.4.csv",csv_stream.getvalue().encode())
    rows=[r"\begin{tabular}{lrrr}",r"\hline",
          r"Політика & $L/\sqrt{N}$ & Скорочення, \% & Час добору, мс \\",r"\hline"]
    for label,row in zip(NAMES,table,strict=True):
        nums=(row["normalized_work"],row["relative_reduction_percent"],row["mean_selection_ms"])
        rows.append(" & ".join([label,*(f"{v:.{dec}f}".replace(".",",") for v,dec in zip(nums,(4,2,3),strict=True))])+r" \\")
    rows.extend([r"\hline",r"\end{tabular}"])
    atomic_write(output/"table-4.4.tex",("\n".join(rows)+"\n").encode())


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role",choices=COUNTS)
    parser.add_argument("source",type=Path)
    parser.add_argument("model",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--workers",type=int,default=6)
    args=parser.parse_args()
    if not 1<=args.workers<=6:
        raise ValueError("Unbounded workers")
    source,model,output=(p.resolve() for p in (args.source,args.model,args.output))
    manifest,source_hash=load_input_manifest(source)
    if manifest["split_context_counts"]!=COUNTS[args.role]:
        raise ValueError("Unexpected frozen cohort")
    model_path,predictions=load_predictions(model,source_hash,args.role)
    entries=[entry for entry in manifest["entries"] if split_for(entry["context_index"])=="test"]
    if set(predictions)!={entry["context_index"] for entry in entries} or len(entries)!=COUNTS[args.role]["test"]:
        raise ValueError("Held-out paired inputs do not match")
    binding={"role":args.role,"runner_sha256":file_sha256(Path(__file__)),"dataset_sha256":source_hash,
             "model_sha256":file_sha256(model_path),"holdout_sha256":file_sha256(model/"result.json"),
             "seed":ROOT_SEED,"repeats":REPEATS,"max_transitions":WORK_LIMIT,"attempts":ATTEMPTS,"weights":WEIGHTS,
             "workers":args.workers}
    output.mkdir(parents=True,exist_ok=True)
    intent=output/"intent.json"
    if intent.is_file() and intent.read_bytes()!=canonical_bytes(binding):
        raise ValueError("Paired-run intent changed")
    if not intent.is_file():
        atomic_write(intent,canonical_bytes(binding))
    done,pending=[],[]
    for part,start in enumerate(range(0,len(entries),10)):
        chunk=entries[start:start+10]
        receipt_path=output/f"part-{part:03}.receipt.json"
        if receipt_path.is_file():
            receipt=json.loads(receipt_path.read_bytes())
            if (receipt["binding"]!=binding or receipt["name"]!=f"part-{part:03}.json" or
                receipt["indices"]!=[e["context_index"] for e in chunk] or file_sha256(output/receipt["name"])!=receipt["sha256"]):
                raise ValueError("Unable to adopt paired receipt")
            done.append(receipt)
        else:
            pending.append((source,output,binding,part,chunk,[predictions[e["context_index"]] for e in chunk],args.role))
    started=time.perf_counter()
    with ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(model_path,)) as executor:
        futures=[executor.submit(part_job,*chunk) for chunk in pending]
        for job in as_completed(futures):
            done.append(job.result())
            if len(done)%5==0:
                print(f"paired groups {sum(p['groups'] for p in done)}",flush=True)
    done.sort(key=lambda p:p["part"])
    groups=[g for part in done for g in json.loads((output/part["name"]).read_bytes())]
    expected=len(entries)*3*REPEATS*len(POLICIES)
    if len(groups)!=len(entries)*3:
        raise ValueError("Wrong paired group coverage")
    table=summarize(groups)
    if sum(row["rows"] for row in table)!=expected:
        raise ValueError("Wrong paired outcome coverage")
    render(output,table)
    proof={"binding":binding,"parts":done,"rows":expected,"groups":len(groups),"contexts":len(entries),
           "qualification_parity":sum(g["qualification_parity"] for g in groups),"summary":table,
           "output_sha256":{p:file_sha256(output/p) for p in ("table-4.4.csv","table-4.4.tex")}}
    atomic_write(output/"result.json",canonical_bytes(proof))
    print(json.dumps({"contexts":len(entries),"groups":len(groups),"rows":expected,"parity":proof["qualification_parity"],
                      "result_sha256":file_sha256(output/"result.json"),"wall_seconds":time.perf_counter()-started}),flush=True)


if __name__=="__main__":
    main()
