"""Small preregisterable arithmetic/flag ablation, never a Cartesian product.

One random-control candidate from the first test context of each declared model
stratum; no ML model is reused to score a changed walk. Floyd has its separate
durable post-drain acceptance test, and is never combined with stateful NB.
"""
import json
from pathlib import Path

from adaptive_rho.pilot.materialize import checked_file
from adaptive_rho.selection.selector import checked_manifest, executable_walk, hard_validate
from adaptive_rho.selection.native_walk import executable_native_walk
from adaptive_rho.spectral.evaluator import CurveContext, add
from adaptive_rho.spectral.walk_v2 import WalkSemantics, evaluate
from adaptive_rho.spectral.pipeline import canonical_bytes, sha256
from adaptive_rho.pilot.conversion import conversion_binding


def prepare(project: Path, primary: Path, generation: Path, output: Path) -> dict:
    project, primary, generation, output = (p.resolve() for p in (project, primary, generation, output))
    if any(project/"artifacts" not in p.parents for p in (primary, generation, output)) or output.exists():
        raise ValueError("scoped inputs and new immutable ablation output required")
    manifest, generation_hash = checked_manifest(generation)
    source_plan = json.loads((primary/"series-plan.json").read_text())
    selected = {}
    for unit in sorted(source_plan, key=lambda u: (u["context_id"], u["paired_seed"], u["method"])):
        if unit["method"] != "random_static":
            continue
        settings = json.loads(checked_file(primary, unit["settings_path"], unit["settings_sha256"]).read_text())
        context = json.loads(checked_file(project, settings["context_path"], unit["lineage"]["context_sha256"]).read_text())
        if unit["lineage"]["generation_manifest"] != generation_hash:
            raise ValueError("ablation ancestry mismatch")
        selected.setdefault(context["model_mode"], (unit, settings, context))
    if set(selected) != {"weierstrass", "edwards_convertible"}:
        raise ValueError("both declared arithmetic strata required")
    docs, units = {}, []
    output_relative = output.relative_to(project).as_posix()
    for mode, (base, settings, context) in sorted(selected.items()):
        original = json.loads(checked_file(project, settings["selected_policy_path"], base["lineage"]["native_policy_sha256"]).read_text())
        candidate_id = original["walk_configuration"]["candidate_id"]
        entry = next(e for e in manifest["entries"] if e["context_sha256"] == base["lineage"]["context_sha256"])
        candidates = [json.loads(line) for line in checked_file(generation, entry["candidate_path"], entry["candidate_sha256"]).read_text().splitlines() if line]
        candidate = next(c for c in candidates if c["candidate_id"] == candidate_id)
        hard_validate(context, candidate, (base["r"],))
        curve = CurveContext.from_document(context)
        increments = [(int(s["x"]), int(s["y"])) for s in candidate["steps"]]
        inverse_pairs = sum(add(a, b, curve.p, curve.a) is None for i, a in enumerate(increments) for b in increments[i+1:])
        for variant in ("affine_reference", "native", "native_negation", "native_nonbacktracking"):
            semantics = WalkSemantics(mapping=tuple(range(base["r"])), negation=variant == "native_negation",
                                      non_backtracking=variant == "native_nonbacktracking")
            config = executable_walk(candidate) if variant == "affine_reference" else executable_native_walk(candidate,
                arithmetic_mode="native_edwards_v2" if mode == "edwards_convertible" else "native_jacobian_v2", semantics=semantics)
            diagnostic = evaluate(curve, increments, semantics, exact=True)
            if diagnostic["status"] != "ok":
                raise ValueError("ablation reduced evaluator not feasible/fully supported")
            unit_id = "ablation-"+sha256(canonical_bytes([base["unit_id"], variant])).removeprefix("sha256:")[:22]
            policy_name, settings_name = f"units/{unit_id}/policy.json", f"units/{unit_id}/settings.json"
            conversion = conversion_binding(context, config["arithmetic_mode"])
            docs[policy_name] = canonical_bytes({"schema_version": "pilot-policy.2", "configuration_hash": config["configuration_hash"],
                "conversion": conversion, "conversion_sha256": None if conversion is None else conversion["sha256"],
                "walk_configuration": config, "ml_selection_used": False, "reduced_diagnostic": diagnostic,
                "nonbacktracking_is_noop": variant == "native_nonbacktracking" and inverse_pairs == 0}, indent=2)
            changed = {**settings, "experiment_id": unit_id, "selected_policy_path": output_relative+"/"+policy_name,
                       "expected_policy_sha256": sha256(docs[policy_name]), "output_root": output_relative+f"/units/{unit_id}/result"}
            docs[settings_name] = canonical_bytes(changed, indent=2)
            units.append({**base, "unit_id": unit_id, "method": variant, "settings_path": settings_name,
                "settings_sha256": sha256(docs[settings_name]), "arithmetic_mode": config["arithmetic_mode"],
                "requires_adaptive_session": False, "lineage": {"context_sha256": base["lineage"]["context_sha256"],
                    "generation_manifest": generation_hash, "native_policy_sha256": sha256(docs[policy_name]),
                    "configuration_hash": config["configuration_hash"], "semantics_hash": semantics.digest,
                    "non_backtracking_noop": variant == "native_nonbacktracking" and inverse_pairs == 0,
                    "purpose": "separate_ablation_no_ml_labels_reused"}})
    units.sort(key=lambda u: sha256(canonical_bytes([u["unit_id"], "ablation-order.1"])))
    docs["series-plan.json"] = canonical_bytes(units, indent=2)
    result = {"schema_version": "pilot-ablation-preparation.1", "unit_count": len(units),
              "model_reused_for_changed_semantics": False, "floyd": "separate durable post-drain test; NB unsupported",
              "files": {name: sha256(data) for name, data in docs.items()}}
    output.mkdir(parents=True, exist_ok=False)
    for name, data in docs.items():
        path = output/name; path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(data)
    with (output/"manifest.json").open("xb") as stream:
        stream.write(canonical_bytes(result, indent=2))
    return result
