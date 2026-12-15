"""Finite array and inference-parity checks used at numeric boundaries."""
import numpy as np
from adaptive_rho.selection_rules import finite_number


def finite_array(values, name):
    array = np.asarray(values)
    try:
        valid = array.size > 0 and np.all(np.isfinite(array))
    except TypeError:
        valid = False
    if not valid:
        raise ValueError(f"{name} must be nonempty and finite")
    return array


def parity_error(expected, actual, tolerance):
    finite_number(tolerance, "parity tolerance")
    if tolerance < 0:
        raise ValueError("parity tolerance must be nonnegative")
    expected = finite_array(expected, "expected predictions")
    actual = finite_array(actual, "actual predictions")
    if expected.shape != actual.shape:
        raise ValueError("prediction shape mismatch")
    with np.errstate(over="ignore", invalid="ignore"):
        error = float(np.max(np.abs(actual - expected)))
    finite_number(error, "parity error")
    if error > tolerance:
        raise ValueError(f"inference parity failed: {error} > {tolerance}")
    return error
