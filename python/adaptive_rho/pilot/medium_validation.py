"""Independent acceptance for synthetic 36–40-bit calibration artifacts."""

from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import dataclass
from functools import lru_cache

from adaptive_rho.spectral.evaluator import Point, add, multiply


PROFILE = "medium-calibration.1"
MAX_OBJECT_BYTES = 131072
CONTEXT_FIELDS = {"a", "b", "cofactor", "context_id", "field_bits", "full_curve_order", "generator",
                  "model_mode", "modulus", "split", "subgroup_order", "target"}
OUTCOME_FIELDS = {"schema_version", "campaign_id", "unit_id", "context_id", "manifest_sha256",
                  "context_sha256", "configuration_sha256", "status", "transitions", "discrete_log"}
UNSOLVED = {"throughput_complete", "timeout", "work_limit", "budget_stop", "uninformative", "error"}
_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,95}")


def _digest(content: bytes) -> str:
    return "sha256:" + hashlib.sha256(content).hexdigest()


def context_hash(document: dict) -> str:
    return _digest(json.dumps(document, ensure_ascii=True, separators=(",", ":"), sort_keys=True,
                              allow_nan=False).encode("ascii"))


def _unique(pairs: list[tuple]) -> dict:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate JSON key")
    return result


def checked_json(content: bytes, expected: str) -> dict:
    if len(content) > MAX_OBJECT_BYTES or _DIGEST.fullmatch(expected) is None or _digest(content) != expected:
        raise ValueError("artifact size or SHA-256 mismatch")
    result = json.loads(content, object_pairs_hook=_unique)
    if not isinstance(result, dict):
        raise ValueError("artifact is not a JSON object")
    return result


def _integer(value: object, maximum: int) -> int:
    if not isinstance(value, str) or re.fullmatch(r"0|[1-9][0-9]{0,12}", value) is None:
        raise ValueError("noncanonical bounded integer")
    number = int(value)
    if number > maximum:
        raise ValueError("integer exceeds medium calibration bounds")
    return number


@lru_cache(maxsize=16)
def _prime(n: int) -> bool:
    # Deterministic witness set for n < 2^64. Inputs are capped at 42 bits.
    if n < 3 or n % 2 == 0:
        return n == 2
    d, exponent = n - 1, 0
    while d % 2 == 0:
        d //= 2
        exponent += 1
    for base in (2, 325, 9375, 28178, 450775, 9780504, 1795265022):
        if base % n == 0:
            continue
        residue = pow(base, d, n)
        if residue in (1, n - 1):
            continue
        for _ in range(exponent - 1):
            residue = residue * residue % n
            if residue == n - 1:
                break
        else:
            return False
    return True


@dataclass(frozen=True)
class MediumContext:
    context_id: str
    p: int
    q: int
    generator: tuple[int, int]
    target: tuple[int, int]
    sha256: str


def _point(value: object, p: int, q: int) -> tuple[int, int]:
    if not isinstance(value, dict) or value.keys() != {"x", "y"}:
        raise ValueError("finite point required")
    x, y = (_integer(value[label], p - 1) for label in ("x", "y"))
    if (y * y - x * x * x - x) % p != 0 or multiply((x, y), q, p, 1) is not None:
        raise ValueError("point is outside the certified subgroup")
    return x, y


def validate_context(document: dict) -> MediumContext:
    if document.keys() != CONTEXT_FIELDS or document["a"] != "1" or document["b"] != "0" or (
        document["cofactor"], document["model_mode"], document["split"]
    ) != ("4", "weierstrass", "test"):
        raise ValueError("unsupported synthetic medium context")
    p = _integer(document["modulus"], (1 << 42) - 1)
    q = _integer(document["subgroup_order"], (1 << 40) - 1)
    order = _integer(document["full_curve_order"], 1 << 42)
    context_id = document["context_id"]
    if not 36 <= q.bit_length() <= 40 or p != 4 * q - 1 or p % 4 != 3 or order != p + 1:
        raise ValueError("unsupported field/order certificate")
    if type(document["field_bits"]) is not int or document["field_bits"] != p.bit_length() or not (
        isinstance(context_id, str) and re.fullmatch(fr"local-medium-{q.bit_length()}-[0-9]{{2}}", context_id)
    ):
        raise ValueError("context identity or advertised bit count mismatch")
    if not _prime(p) or not _prime(q):
        raise ValueError("field or subgroup order is composite")
    # For y² = x³ + x over p = 3 mod 4, #E = p + 1. With the
    # certified cofactor and prime q, every finite nonidentity q-torsion point has order q.
    return MediumContext(context_id, p, q, _point(document["generator"], p, q),
                         _point(document["target"], p, q), context_hash(document))


def validate_increments(ctx: MediumContext, rows: list[dict]) -> None:
    if len(rows) not in (8, 16, 32):
        raise ValueError("invalid increment table length")
    seen: set[int] = set()
    for row in rows:
        if row.keys() != {"alpha", "beta", "x", "y"}:
            raise ValueError("invalid increment shape")
        a, b = (_integer(row[label], ctx.q - 1) for label in ("alpha", "beta"))
        point: Point = _point({k: row[k] for k in ("x", "y")}, ctx.p, ctx.q)
        rebuilt = add(multiply(ctx.generator, a, ctx.p, 1), multiply(ctx.target, b, ctx.p, 1), ctx.p, 1)
        if rebuilt != point or point[0] in seen:
            raise ValueError("increment binding mismatch, duplicate, or inverse pair")
        seen.add(point[0])


@dataclass(frozen=True)
class OutcomeBinding:
    campaign_id: str
    unit_id: str
    manifest_sha256: str
    configuration_sha256: str
    object_version: str
    object_sha256: str
    max_transitions: int


def verify_outcome(ctx: MediumContext, binding: OutcomeBinding, content: bytes, observed_version: str) -> str:
    if not binding.object_version or len(binding.object_version) > 1024 or binding.object_version == "null" or (
        binding.object_version != observed_version
    ):
        raise ValueError("S3 VersionId mismatch")
    if any(_DIGEST.fullmatch(x) is None for x in (binding.manifest_sha256, binding.configuration_sha256,
                                                ctx.sha256)) or not _ID.fullmatch(binding.campaign_id) or not _ID.fullmatch(binding.unit_id):
        raise ValueError("invalid reviewed binding")
    if type(binding.max_transitions) is not int or not 1 <= binding.max_transitions <= 8 * (math.isqrt(ctx.q - 1) + 1):
        raise ValueError("invalid reviewed transition limit")
    row = checked_json(content, binding.object_sha256)
    identity = {"schema_version": PROFILE, "campaign_id": binding.campaign_id, "unit_id": binding.unit_id,
                "context_id": ctx.context_id, "manifest_sha256": binding.manifest_sha256,
                "context_sha256": ctx.sha256, "configuration_sha256": binding.configuration_sha256}
    if row.keys() != OUTCOME_FIELDS or any(row.get(key) != value for key, value in identity.items()):
        raise ValueError("result does not match the reviewed identity")
    transitions = row["transitions"]
    if type(transitions) is not int or not 0 <= transitions <= binding.max_transitions:
        raise ValueError("result exceeds the reviewed transition limit")
    status = row["status"]
    if status == "solved":
        scalar = _integer(row["discrete_log"], ctx.q - 1)
        if transitions == 0 or multiply(ctx.generator, scalar, ctx.p, 1) != ctx.target:
            raise ValueError("independent kP=Q verification failed")
    elif not isinstance(status, str) or status not in UNSOLVED or row["discrete_log"] is not None or (
        status == "throughput_complete" and transitions != binding.max_transitions
    ):
        raise ValueError("invalid non-solution outcome")
    return status
