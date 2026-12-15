"""Recompute the 300 frozen fixed-work references using the exact research worker image."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys

from chapter4_local_workload import fixed_work
from verify_chapter4_local_series import validate_fixed


def canonical(value):
    return (json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()


source=Path(sys.argv[1]).read_bytes()
assert sha256(source).hexdigest()=="1fa3c0f3a427f1ab0a4884c66d5930f005704caa544df8e75394c4f680d34bad"
scope=json.loads(source)
inputs={}
counts=Counter()
for identity,row in scope["runs"].items():
    if row["kind"] not in ("S6","S7"):
        continue
    counts[row["kind"]]+=1
    payload=row["input"]
    key=(payload["condition"],payload["repeat"])
    core={k:v for k,v in payload.items() if k!="treatment"}
    if inputs.setdefault(key,core)!=core:
        raise ValueError(f"Paired work input changed: {identity}")
assert counts=={"S6":600,"S7":600} and len(inputs)==300
reference={}
for (condition,repeat),payload in sorted(inputs.items()):
    ctx=payload["context"]
    seed=int(payload["seed"])
    rows=fixed_work(ctx,list(range(64)),seed,192)
    validate_fixed(rows,ctx,seed,192)
    digest="sha256:"+sha256(canonical(rows)).hexdigest()
    reference[f"{condition:02d}/{repeat}"]={"context_id":ctx["context_id"],"seed":payload["seed"],
        "row_hash":digest,"transitions":sum(entry[1] for entry in rows),"input_sha256":"sha256:"+sha256(canonical(payload)).hexdigest()}
assert all(value["transitions"]==12288 for value in reference.values())
print(json.dumps({"status":"PASS","count":len(reference),"registered_runs":sum(counts.values()),
                  "unique_pairs":reference},separators=(",",":")))
