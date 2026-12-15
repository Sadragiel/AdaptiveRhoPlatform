"""Verify a completed or resumable Chapter 4 candidate cohort."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def verified(path, digest):
    data = path.read_bytes()
    if sha256(data) != digest.removeprefix("sha256:"):
        raise ValueError(f"Digest mismatch: {path.name}")
    return data


def check(directory, expected, minimum):
    path = directory / "manifest.json"
    digest = (directory / "manifest.sha256").read_text(encoding="ascii").split()[0]
    manifest = json.loads(verified(path, digest))
    if manifest["expected_contexts"] != expected or not minimum <= manifest["completed_contexts"] <= expected:
        raise ValueError("Unexpected cohort size")
    entries = manifest["entries"]
    observed = len(entries)
    if observed != manifest["completed_contexts"] or manifest["complete"] != (observed == expected):
        raise ValueError("Manifest completion mismatch")
    expected_strata, strata = Counter(), Counter()
    candidate_count = 0
    keys = set()
    for pos, row in enumerate(entries):
        context_path = f"contexts/{pos:06}.json"
        candidate_path = f"candidates/{pos:06}.jsonl"
        if (row["context_index"], row["context_path"], row["candidate_path"], row["candidate_count"]) != (
                pos, context_path, candidate_path, 96):
            raise ValueError("Noncanonical cohort member")
        context = json.loads(verified(directory / context_path, row["context_sha256"]))
        test_group = (pos // 4) % 10
        expected_strata[(12 + pos % 2, ("weierstrass", "edwards_convertible")[pos // 2 % 2],
                         "train" if test_group < 8 else "validation" if test_group == 8 else "test")] += 1
        strata[(context["field_bits"], context["model_mode"], context["split"])] += 1
        key = tuple(context[k] for k in ("modulus", "a", "b")) + tuple(context["target"][k] for k in ("x", "y"))
        if key in keys:
            raise ValueError("Same target on same curve assigned more than once")
        keys.add(key)
        rows = [json.loads(line) for line in verified(directory / candidate_path, row["candidate_sha256"]).splitlines()]
        if len(rows) != 96 or len({item["candidate_id"] for item in rows}) != 96 or Counter(
                item["r"] for item in rows) != {8: 32, 16: 32, 32: 32}:
            raise ValueError("Incomplete candidate matrix")
        if any(item["context_id"] != context["context_id"] or item["split"] != context["split"] or
               item["validation_status"] != "valid" for item in rows):
            raise ValueError("Candidate identity, split or validity mismatch")
        candidate_count += len(rows)
    if strata != expected_strata or manifest["candidate_rows"] != candidate_count:
        raise ValueError("Unbalanced split or incorrect candidate count")
    return {"manifest_sha256": digest, "contexts": observed, "candidates": candidate_count,
            "complete": manifest["complete"], "split": manifest["split_context_counts"],
            "strata": [{"field_bits": bits, "mode": mode, "split": split, "count": count}
                       for (bits, mode, split), count in sorted(strata.items())]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("expected_contexts", type=int, choices=(40, 5000))
    parser.add_argument("--minimum", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(check(args.directory, args.expected_contexts, args.minimum)))


if __name__ == "__main__":
    main()
