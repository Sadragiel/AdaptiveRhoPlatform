"""Independent JSON Schema validation for Step 06 shards and split isolation."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from jsonschema import Draft202012Validator


def validate(output: Path, schemas: Path) -> dict[str, int]:
    context_validator = Draft202012Validator(json.loads((schemas / "context.schema.json").read_text(encoding="utf-8")))
    candidate_validator = Draft202012Validator(json.loads((schemas / "candidate.schema.json").read_text(encoding="utf-8")))
    contexts: dict[str, str] = {}
    context_rows = 0
    candidate_rows = 0
    for path in sorted((output / "contexts").glob("*.json")):
        document = json.loads(path.read_text(encoding="utf-8"))
        context_validator.validate(document)
        contexts[document["context_id"]] = document["split"]
        context_rows += 1
    for path in sorted((output / "candidates").glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line:
                continue
            document = json.loads(line)
            candidate_validator.validate(document)
            if contexts.get(document["context_id"]) != document["split"]:
                raise ValueError(f"split leakage for {document['candidate_id']}")
            if len(document["steps"]) != document["r"]:
                raise ValueError(f"r mismatch for {document['candidate_id']}")
            candidate_rows += 1
    return {"contexts": context_rows, "candidates": candidate_rows}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--schemas", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(validate(args.output, args.schemas), sort_keys=True))


if __name__ == "__main__":
    main()
