"""Validate Step 07 labels, hashes, field namespaces, and split isolation."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from jsonschema import Draft202012Validator


def digest(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def validate(output: Path, candidate_root: Path, schemas: Path) -> dict[str, int]:
    schema = json.loads((schemas / "spectral-label.schema.json").read_text(encoding="utf-8"))
    validator = Draft202012Validator(schema)
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    candidate_manifest = json.loads((candidate_root / "manifest.json").read_text(encoding="utf-8"))
    if manifest["input_manifest_hash"] != digest(candidate_root / "manifest.json"):
        raise ValueError("source manifest linkage failed")
    context_splits = {}
    for entry in candidate_manifest["entries"]:
        context = json.loads((candidate_root / entry["context_path"]).read_text(encoding="utf-8"))
        context_splits[context["context_id"]] = context["split"]
    identifiers = set()
    rows = exact_ok = failures = 0
    for entry in manifest["entries"]:
        path = output / entry["label_path"]
        if digest(path) != entry["label_sha256"]:
            raise ValueError("label shard hash mismatch")
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line:
                continue
            document = json.loads(line)
            validator.validate(document)
            if document["candidate_id"] in identifiers:
                raise ValueError("duplicate candidate label")
            identifiers.add(document["candidate_id"])
            if context_splits.get(document["context_id"]) != document["split"]:
                raise ValueError("split leakage")
            exact = document["exact_result"]
            if any(key.startswith("sampled_") or key.startswith("predicted_") for key in exact):
                raise ValueError("exact namespace contamination")
            for estimate in document["sampled_estimates"]:
                if any(key.startswith("exact_") or key.startswith("predicted_") for key in estimate):
                    raise ValueError("sampled namespace contamination")
                failures += int(estimate["status"] != "ok")
            exact_ok += int(exact["status"] == "ok")
            rows += 1
    if rows != manifest["label_rows"]:
        raise ValueError("manifest label count mismatch")
    return {"rows": rows, "exact_ok": exact_ok, "recorded_non_ok_sample_levels": failures}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--candidate-root", type=Path, required=True)
    parser.add_argument("--schemas", type=Path, required=True)
    arguments = parser.parse_args()
    print(json.dumps(validate(arguments.output, arguments.candidate_root, arguments.schemas), sort_keys=True))


if __name__ == "__main__":
    main()
