"""Freeze the one common configuration capsule consumed by pilot stage hosts."""
from __future__ import annotations
from pathlib import Path

from adaptive_rho.analysis.profile import profile_hash, validate_profile
from adaptive_rho.pilot.settings import compile_settings
from adaptive_rho.spectral.pipeline import canonical_bytes, file_sha256, sha256


def build(profile: dict, experiment_id: str, output: Path, profile_source: Path | None = None) -> dict:
    validate_profile(profile)
    if profile["data_role"] != "pilot_holdout" or output.exists() or not experiment_id.startswith("v2-"):
        raise ValueError("new v2 holdout capsule required")
    capsule = {"schema_version": "pilot-cloud-capsule.1", "experiment_id": experiment_id,
               "profile": profile, "profile_hash": profile_hash(profile),
               "compiled_settings": compile_settings(profile, "artifacts/pilot", experiment_id)}
    raw = canonical_bytes(capsule)
    manifest = {"schema_version": "pilot-cloud-capsule-manifest.1", "experiment_id": experiment_id,
                "capsule_sha256": sha256(raw), "capsule_bytes": len(raw), "profile_hash": capsule["profile_hash"],
                "profile_source_sha256": None if profile_source is None else file_sha256(profile_source),
                "publication_authorized": False, "launch_authorized": False}
    output.mkdir(parents=True, exist_ok=False)
    with (output/"capsule.json").open("xb") as stream:
        stream.write(raw)
    with (output/"manifest.json").open("xb") as stream:
        stream.write(canonical_bytes(manifest, indent=2))
    return manifest
