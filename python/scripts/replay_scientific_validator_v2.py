"""Offline replay of the read-only scientific validator semantic path.

The downloader is deliberately separate from this program.  This program never
opens a socket: it consumes one outer stage manifest, a directory of objects
named by their SHA-256 hex digest, and the deployment-frozen validator scope.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from adaptive_rho.scientific_validator_dispatch_v2 import dispatch_contract
from adaptive_rho.scientific_validator_envelope_v2 import dispatch_envelope
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes
from adaptive_rho.scientific_validator_wire_v2 import validate_wire


def _arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--outer-manifest", type=Path, required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--scope", type=Path, required=True)
    parser.add_argument("--scope-hash", required=True)
    parser.add_argument("--manifest-key", required=True)
    parser.add_argument("--manifest-version", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--wire", type=Path)
    return parser.parse_args()


def _canonical_scope(path: Path) -> bytes:
    value = json.loads(path.read_text(encoding="utf-8"))
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def main() -> int:
    args = _arguments()
    manifest_bytes = args.outer_manifest.read_bytes()
    if _sha(manifest_bytes) != args.manifest_sha256:
        raise ValueError("outer manifest hash mismatch")
    manifest = json.loads(manifest_bytes)
    by_version = {}
    for item in manifest["files"]:
        path = args.objects / item["sha256"][7:]
        data = path.read_bytes()
        if len(data) != item["bytes"] or _sha(data) != item["sha256"]:
            raise ValueError(f"cached object mismatch: {item['path']}")
        by_version[(item["key"], item["version_id"])] = data

    def read(key: str, version: str, maximum: int) -> bytes:
        data = by_version[(key, version)] if key != args.manifest_key else manifest_bytes
        if len(data) > maximum:
            raise ValueError("cached object exceeds validator byte cap")
        return data

    scope = load_scope_bytes(_canonical_scope(args.scope), args.scope_hash)
    ref = {
        "stage": "generation",
        "experiment_id": manifest["experiment_id"],
        "configuration_hash": manifest["configuration_hash"],
        "key": args.manifest_key,
        "version_id": args.manifest_version,
        "sha256": args.manifest_sha256,
    }
    contract = json.dumps({
        "schema_version": "2.0.0",
        "stage": "generation",
        "experiment_id": manifest["experiment_id"],
        "configuration_hash": manifest["configuration_hash"],
        "refs": [ref],
    }, separators=(",", ":")).encode()
    result = dispatch_contract(
        contract,
        read,
        scope=scope,
        check_accepted=lambda predecessors: (
            None if predecessors == [] else (_ for _ in ()).throw(ValueError("unexpected predecessor"))
        ),
        check_execution=lambda *_: (_ for _ in ()).throw(ValueError("unexpected execution check")),
        check_deadline=lambda: None,
    )
    wire_result = None
    wire_sha256 = None
    if args.wire:
        wire = args.wire.read_bytes()
        event = json.loads(wire)
        wire_result = validate_wire(
            wire,
            code_hash=event["code_hash"],
            validate_contract=lambda raw, active: dispatch_envelope(
                raw, read, scope=scope, check_deadline=active
            ),
            now=lambda: event["deadline"] - 1,
            check_deadline=lambda: None,
        ).decode()
        wire_sha256 = _sha(wire)
    print(json.dumps({
        "outcome": "accepted",
        "contract_sha256": _sha(contract),
        "outer_manifest_sha256": args.manifest_sha256,
        "objects_verified": len(manifest["files"]),
        "semantic_result": result,
        "wire_sha256": wire_sha256,
        "wire_result": wire_result,
    }, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
