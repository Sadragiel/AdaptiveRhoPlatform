"""Independent Table 4.2 measurement on every frozen TEST group."""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import csv
import io
import json
import math
from pathlib import Path
import time

import numpy as np

from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, file_sha256, load_input_manifest
from chapter4_exact_labels import COUNTS, RS, read_context, split_for
from qualify_chapter4_spectral import MODES, ROOT_SEED, REPEATS, SHORTLIST, EXACT_LIMIT, aggregate, measure_group, score
from adaptive_rho.spectral.evaluator import CurveContext

MODE_LABELS = ("Точне перелічення", "Вибіркове 256×3", "Вибіркове 1024×3", "Уточнення 256→1024")


def load_test_exact(root, manifest):
    results = {}
    for part in manifest["parts"]:
        if part["split"] != "test":
            continue
        file = root / part["name"]
        if file_sha256(file) != part["sha256"]:
            raise ValueError("Indexed label shard hash mismatch")
        with np.load(file, allow_pickle=False) as data:
            if list(data["indices"]) != part["indices"] or data["labels"].shape[1:] != (3,32):
                raise ValueError("Indexed label shard mismatch")
            for ordinal,index in enumerate(data["indices"]):
                if int(index) in results or split_for(int(index))!="test":
                    raise ValueError("Mixed or duplicate TEST label")
                results[int(index)]={"labels":data["labels"][ordinal].tolist(),
                                     "ids":data["ids"][ordinal].tolist()}
    return results


def compact(item):
    out={"status":item["status"],"value":score(item)}
    if "exact_spectral_gap" in item:
        out["exact_spectral_gap"]=item["exact_spectral_gap"]
    if "sampled_spectral_gap_mean" in item:
        out["sampled_spectral_gap_mean"]=item["sampled_spectral_gap_mean"]
    if "sample_count" in item:
        out["sample_count"]=item["sample_count"]
    if "repeat_estimates" in item:
        out["repeat_estimates"]=[{k:repeat[k] for k in ("repeat","seed","spectral_gap")} for repeat in item["repeat_estimates"]]
    if "failures" in item:
        out["failures"]=[{k:failure[k] for k in ("repeat","seed","error_type","error") if k in failure}
                         for failure in item["failures"]]
    return out


def bench_part(source, output, part, entries, labels, binding):
    groups=[]
    delta=0.0
    started=time.process_time()
    for entry,reference in zip(entries,labels,strict=True):
        doc,rows=read_context(source,entry)
        context=CurveContext.from_document(doc)
        if doc["split"]!="test":
            raise ValueError("Benchmark requires held-out groups")
        for i,r in enumerate(RS):
            candidates=[c for c in rows if c["r"]==r]
            ids=[c["candidate_id"] for c in candidates]
            if ids!=reference["ids"][i]:
                raise ValueError("Exact candidate provenance mismatch")
            order=(entry["context_index"]+i)%len(MODES)
            observed={}
            for mode in MODES[order:]+MODES[:order]:
                start=time.process_time_ns()
                method=measure_group(context,candidates,mode)
                cpu=time.process_time_ns()-start
                method["wall_ns"]=method["elapsed_ns"]
                # Pool workers overlap on different contexts; use worker CPU seconds for ratios.
                method["elapsed_ns"]=cpu
                method["levels"]=[{key:compact(item) for key,item in level.items()} for level in method["levels"]]
                observed[mode]=method
            exact=observed["exact"]["final_scores"]
            if any(exact[key] is None or not math.isfinite(exact[key]) for key in ids):
                raise ValueError("Incomplete independent exact enumeration")
            mismatch=max(abs(exact[key]-expected) for key,expected in zip(ids,reference["labels"][i],strict=True))
            if mismatch>1e-10:
                raise ValueError("Disagreement between benchmark and accelerated exact labels")
            delta=max(delta,mismatch)
            groups.append({"context_id":doc["context_id"],"index":entry["context_index"],"r":r,"candidate_ids":ids,
                           "source_context_sha256":entry["context_sha256"],"source_candidates_sha256":entry["candidate_sha256"],
                           "modes":observed})
    fname=f"part-{part:03}.json"
    atomic_write(output/fname,canonical_bytes(groups))
    receipt={"part":part,"name":fname,"sha256":file_sha256(output/fname),"binding":binding,
             "indices":[e["context_index"] for e in entries],"groups":len(groups),
             "max_exact_delta":delta,"seconds":time.process_time()-started}
    atomic_write(output/f"part-{part:03}.receipt.json",canonical_bytes(receipt))
    return receipt


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role",choices=COUNTS)
    parser.add_argument("source",type=Path)
    parser.add_argument("labels",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--workers",type=int,default=4)
    args=parser.parse_args()
    if not 1<=args.workers<=8:
        raise ValueError("Unbounded benchmark workers")
    source,labels,output=(x.resolve() for x in (args.source,args.labels,args.output))
    manifest,source_hash=load_input_manifest(source)
    exact=json.loads((labels/"manifest.json").read_bytes())
    counts=COUNTS[args.role]
    if (manifest["split_context_counts"]!=counts or not exact["complete"] or exact["counts"]!=counts or
            exact["binding"]["source_sha256"]!=source_hash or exact["binding"]["role"]!=args.role):
        raise ValueError("Manifest and exact dataset are not bound")
    selected=[entry for entry in manifest["entries"] if split_for(entry["context_index"])=="test"]
    parity=load_test_exact(labels,exact)
    if set(parity)!={e["context_index"] for e in selected} or len(selected)!=counts["test"]:
        raise ValueError("TEST allocation mismatch")
    reference_script=Path(__file__).with_name("qualify_chapter4_spectral.py")
    binding={"role":args.role,"source_sha256":source_hash,"exact_manifest_sha256":file_sha256(labels/"manifest.json"),
             "runner_sha256":file_sha256(Path(__file__)),"reference_sha256":file_sha256(reference_script),
             "modes":MODES,"seed":ROOT_SEED,"repeats":REPEATS,"shortlist":SHORTLIST,"exact_limit":EXACT_LIMIT,
             "workers":args.workers,"timing":"worker process CPU time; separate modes incl. preparation of state/sample plan"}
    output.mkdir(parents=True,exist_ok=True)
    intent=output/"intent.json"
    if intent.is_file() and intent.read_bytes()!=canonical_bytes(binding):
        raise ValueError("Timing benchmark intent changed")
    if not intent.is_file():
        atomic_write(intent,canonical_bytes(binding))
    done,wanted=[],[]
    for part,start in enumerate(range(0,len(selected),10)):
        entries=selected[start:start+10]
        receipt_path=output/f"part-{part:03}.receipt.json"
        if receipt_path.is_file():
            r=json.loads(receipt_path.read_bytes())
            if (r["binding"]!=json.loads(canonical_bytes(binding)) or
                    r["indices"]!=[e["context_index"] for e in entries] or r["name"]!=f"part-{part:03}.json" or
                    file_sha256(output/r["name"])!=r["sha256"]):
                raise ValueError("Cannot adopt spectral benchmark receipt")
            done.append(r)
        else:
            wanted.append((source,output,part,entries,[parity[e["context_index"]] for e in entries],binding))
    started=time.perf_counter()
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        pending=[pool.submit(bench_part,*p) for p in wanted]
        for job in as_completed(pending):
            done.append(job.result())
            if len(done)%5==0:
                print(f"4.2 groups {sum(p['groups'] for p in done)}",flush=True)
    done.sort(key=lambda row:row["part"])
    groups=[group for r in done for group in json.loads((output/r["name"]).read_bytes())]
    if len(groups)!=3*counts["test"] or len({(g["index"],g["r"]) for g in groups})!=len(groups):
        raise ValueError("Spectral coverage is incomplete")
    summaries=aggregate(groups)
    stream=io.StringIO(newline="")
    writer=csv.DictWriter(stream,fieldnames=tuple(summaries[0]))
    writer.writeheader()
    writer.writerows(summaries)
    atomic_write(output/"table-4.2.csv",stream.getvalue().encode())
    lines=[r"\begin{tabular}{lrrrrr}",r"\hline",
           r"Режим & Час, \% & MAE & MAE (спільні) & Збіг, \% & Придатні, \% \\",r"\hline"]
    for name,row in zip(MODE_LABELS,summaries,strict=True):
        cells=[row[k] for k in ("time_percent_of_exact","mae_paired","mae_common","match_percent","usable_percent")]
        values=["—" if v is None else f"{v:.{p}f}".replace(".",",") for v,p in zip(cells,(2,6,6,2,2),strict=True)]
        lines.append(" & ".join([name,*values])+r" \\")
    lines.extend([r"\hline",r"\end{tabular}"])
    atomic_write(output/"table-4.2.tex",("\n".join(lines)+"\n").encode())
    result={"binding":binding,"groups":len(groups),"contexts":counts["test"],"parts":done,
            "max_exact_delta":max(r["max_exact_delta"] for r in done),"summary":summaries,
            "output_sha256":{p:file_sha256(output/p) for p in ("table-4.2.csv","table-4.2.tex")}}
    atomic_write(output/"result.json",canonical_bytes(result))
    print(json.dumps({"groups":len(groups),"contexts":counts["test"],"max_exact_delta":result["max_exact_delta"],
                      "result_sha256":file_sha256(output/"result.json"),"wall_seconds":time.perf_counter()-started}),flush=True)


if __name__=="__main__":
    main()
