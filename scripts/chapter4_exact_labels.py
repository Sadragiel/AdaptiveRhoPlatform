"""Hash-checked, resumable exact spectral labels and feature shards for Chapter 4."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import tempfile
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

from adaptive_rho.spectral.evaluator import CurveContext, candidate_increments, exact_evaluate, subgroup_states, tag
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, file_sha256, load_input_manifest

RS = (8, 16, 32)
COUNTS = {"qualification": {"train": 32, "validation": 4, "test": 4},
          "main": {"train": 4000, "validation": 500, "test": 500}}
LABEL_VERSION = "chapter4-exact-indexed.1"


def split_for(index):
    slot = index // 4 % 10
    return "train" if slot < 8 else "validation" if slot == 8 else "test"


def checked_bytes(path, expected):
    data = path.read_bytes()
    if "sha256:" + hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Digest mismatch for {path}")
    return data


def read_context(root, entry):
    i = entry["context_index"]
    if (entry["context_path"], entry["candidate_path"], entry["candidate_count"]) != (
            f"contexts/{i:06}.json", f"candidates/{i:06}.jsonl", 96):
        raise ValueError("Unexpected source shard identity")
    document = json.loads(checked_bytes(root / entry["context_path"], entry["context_sha256"]))
    rows = [json.loads(line) for line in checked_bytes(root / entry["candidate_path"], entry["candidate_sha256"]).splitlines()]
    split = split_for(i)
    if (document["split"] != split or len(rows) != 96 or len({c["candidate_id"] for c in rows}) != 96 or
            Counter(c["r"] for c in rows) != {8: 32, 16: 32, 32: 32} or
            any(c["context_id"] != document["context_id"] or c["split"] != split or c["validation_status"] != "valid"
                for c in rows)):
        raise ValueError("Bad context/r/candidate/split inventory")
    return document, rows


def indexed_gaps(context, selected, r, points, point_indices, tags):
    indices = np.arange(context.q)
    active, count = np.unique(tags, return_counts=True)
    source = np.searchsorted(active, tags)
    steps = np.asarray([[point_indices[p] for p in candidate_increments(row)] for row in selected], dtype=np.int64)
    destinations = tags[(indices[None, :] + steps[:, tags]) % context.q]
    dimension = len(active)
    buckets = source[None, :] * dimension + np.searchsorted(active, destinations)
    offsets = np.arange(len(selected))[:, None] * dimension * dimension
    size = len(selected) * dimension * dimension
    matrices = np.bincount((buckets + offsets).ravel(), minlength=size).reshape(len(selected), dimension, dimension)
    eigen = np.sort(np.abs(np.linalg.eigvals(matrices / count[None, :, None])), axis=1)
    if not np.isfinite(eigen).all() or np.max(np.abs(eigen[:, -1] - 1)) > 1e-8:
        raise ValueError("Invalid reduced transition eigenvalues")
    return np.clip(1 - eigen[:, -2], 0, 1) if dimension > 1 else np.ones(len(selected))


def label_context(root, entry, parity):
    doc, rows = read_context(root, entry)
    context = CurveContext.from_document(doc)
    if not 2 <= context.q <= 9000:
        raise ValueError("Outside the exact enumeration bound")
    points = subgroup_states(context)
    index = {p: k for k, p in enumerate(points)}
    if len(index) != context.q:
        raise ValueError("Repeated point before full subgroup traversal")
    tags32 = np.fromiter((tag(p, 32) for p in points), dtype=np.int64, count=context.q)
    labels = np.empty((3, 32), dtype=np.float64)
    steps = np.zeros((3, 32, 32, 4), dtype=np.float32)
    features = np.empty((3, 32, 8), dtype=np.float32)
    ids = []
    parity_count = 0
    for group, r in enumerate(RS):
        candidates = [row for row in rows if row["r"] == r]
        tags = tags32 % r
        labels[group] = indexed_gaps(context, candidates, r, points, index, tags)
        ids.append([c["candidate_id"] for c in candidates])
        for i, candidate in enumerate(candidates):
            if len(candidate["steps"]) != r:
                raise ValueError("Unexpected increment count")
            if parity:
                expected = exact_evaluate(context, candidate_increments(candidate), r, 9000, 1e-10, points, tags)
                if expected["status"] != "ok" or abs(expected["exact_spectral_gap"] - labels[group, i]) > 1e-10:
                    raise ValueError("Indexed evaluator differs from reference")
                parity_count += 1
            steps[group, i, :r] = [[int(x["alpha"]) / context.q, int(x["beta"]) / context.q,
                                     int(x["x"]) / context.p, int(x["y"]) / context.p] for x in candidate["steps"]]
            features[group, i] = [doc["field_bits"]/20, (context.q - 1).bit_length()/20,
                                   *(float(r == v) for v in (8,16,32,64)), float(candidate["family"] == "random"),
                                   float(doc["model_mode"] == "edwards_convertible")]
    return labels, steps, features, ids, doc["context_id"], parity_count


def part_job(root, output, split, part, entries, bind, parity):
    started = time.process_time()
    data = [label_context(root, entry, parity) for entry in entries]
    gaps, steps, features, ids, contexts, parity_counts = zip(*data, strict=True)
    filename = f"{split}-{part:03}.npz"
    target = output / filename
    packet = io.BytesIO()
    np.savez(packet, labels=gaps, steps=steps, features=features, ids=ids, contexts=contexts,
             indices=[e["context_index"] for e in entries])
    atomic_write(target, packet.getvalue())
    marker = {"binding":bind, "split":split, "part":part, "name":filename, "sha256":file_sha256(target),
              "indices":[e["context_index"] for e in entries],"contexts":len(entries),"candidates":96*len(entries),
              "reference_verified":sum(parity_counts),"cpu_seconds":time.process_time()-started}
    atomic_write(output / f"{split}-{part:03}.receipt.json",canonical_bytes(marker))
    return marker


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=COUNTS)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    if not 1 <= args.workers <= 8:
        raise ValueError("Unbounded worker count")
    source, output = args.source.resolve(), args.output.resolve()
    manifest, digest = load_input_manifest(source)
    counts = COUNTS[args.role]
    entries = manifest["entries"]
    if (len(entries) != sum(counts.values()) or manifest["candidate_rows"] != 96*len(entries) or
            any(entry["context_index"] != i for i,entry in enumerate(entries)) or manifest["split_context_counts"] != counts):
        raise ValueError("Unexpected candidate manifest")
    bind = {"schema":LABEL_VERSION,"role":args.role,"source_sha256":digest,
            "code_sha256":file_sha256(Path(__file__)), "numpy":np.__version__}
    output.mkdir(parents=True, exist_ok=True)
    intent = output / "intent.json"
    serialized = canonical_bytes(bind)
    if intent.exists() and intent.read_bytes() != serialized:
        raise ValueError("Cannot adopt a different labeling protocol")
    if not intent.exists():
        atomic_write(intent, serialized)
    subsets = {split:[e for e in entries if split_for(e["context_index"]) == split] for split in counts}
    valid_parts = []
    pending = []
    for split, picked in subsets.items():
        for part, start in enumerate(range(0, len(picked), 50)):
            chunk = picked[start:start+50]
            path = output / f"{split}-{part:03}.receipt.json"
            if path.exists():
                receipt = json.loads(path.read_bytes())
                if (receipt["binding"] != bind or receipt["indices"] != [e["context_index"] for e in chunk] or
                        receipt["name"] != f"{split}-{part:03}.npz" or
                        file_sha256(output / receipt["name"]) != receipt["sha256"]):
                    raise ValueError("Corrupted or mismatched label receipt")
                valid_parts.append(receipt)
            else:
                pending.append((source,output,split,part,chunk,bind,args.role=="qualification"))
    started = time.perf_counter()
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(part_job,*each) for each in pending]
        for future in as_completed(futures):
            valid_parts.append(future.result())
            if len(valid_parts) % 10 == 0:
                print(f"exact labels {sum(part['candidates'] for part in valid_parts)}",flush=True)
    valid_parts.sort(key=lambda p:(p["split"],p["part"]))
    totals = Counter()
    for p in valid_parts:
        totals[p["split"]] += p["contexts"]
    if totals != counts:
        raise ValueError("Wrong final context counts")
    result = {"binding":bind,"complete":True,"counts":counts,"candidates":96*sum(totals.values()),"parts":valid_parts,
              "reference_verified":sum(p["reference_verified"] for p in valid_parts),
              "sum_cpu_seconds":sum(p["cpu_seconds"] for p in valid_parts)}
    atomic_write(output / "manifest.json",canonical_bytes(result))
    print(json.dumps({"candidates":result["candidates"],"parity":result["reference_verified"],
                      "manifest":file_sha256(output/"manifest.json"),"wall_seconds":time.perf_counter()-started}),flush=True)


if __name__=="__main__":
    main()
