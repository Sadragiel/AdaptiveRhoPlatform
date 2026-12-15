"""Versioned validation ordering, shared without importing the training runtime."""
import math
from numbers import Real

LEGACY_SELECTION_RULE = "validation-order.1"
CURRENT_SELECTION_RULE = "validation-order.2"


def finite_number(value, name):
    if isinstance(value, bool) or not isinstance(value, Real) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return value


def selection_rule(document):
    # Absence is reserved for existing versioned artifacts, never new output.
    rule = document.get("selection_rule_version", LEGACY_SELECTION_RULE)
    if rule not in (LEGACY_SELECTION_RULE, CURRENT_SELECTION_RULE):
        raise ValueError("unsupported validation selection rule")
    return rule


def validation_selection_key(metrics, rule=CURRENT_SELECTION_RULE):
    regret = finite_number(metrics["mean_regret"], "mean_regret")
    rmse = finite_number(metrics["rmse"], "rmse")
    coefficient = metrics["spearman"]
    if coefficient is not None:
        finite_number(coefficient, "spearman")
        if not -1 <= coefficient <= 1:
            raise ValueError("spearman must be in [-1, 1] or None")
    if rule == LEGACY_SELECTION_RULE:
        return (regret, -(coefficient or -1.0), rmse)
    if rule != CURRENT_SELECTION_RULE:
        raise ValueError("unsupported validation selection rule")
    return (regret, coefficient is None, -(coefficient if coefficient is not None else 0.0), rmse)


def select_accepted_seed(seeds, seed_results, rule=CURRENT_SELECTION_RULE):
    return min(seeds, key=lambda seed: validation_selection_key(seed_results[str(seed)]["validation"], rule))


def matching_selection_rules(manifest, metrics):
    if ("selection_rule_version" in manifest) != ("selection_rule_version" in metrics):
        raise ValueError("manifest/metrics selection rule presence differs")
    if selection_rule(manifest) != selection_rule(metrics):
        raise ValueError("manifest/metrics selection rule differs")
    return selection_rule(metrics)
