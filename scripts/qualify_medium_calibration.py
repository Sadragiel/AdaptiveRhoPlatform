"""Read-only qualification of the frozen calibration cohort and two A inputs."""

import argparse
import json
import math
from pathlib import Path

from adaptive_rho.pilot import medium_validation
from adaptive_rho.spectral.pipeline import file_sha256


EXPECTED = "sha256:19a3c2c7b4b4ad2f283f11e5bd3a53df93d4feb75e9befc99032f137956ebc2d"
PLANNED = ("local-medium-36-60", "local-medium-40-59")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cohort", type=Path)
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    frozen = medium_validation.checked_json(args.cohort.read_bytes(), EXPECTED)
    if frozen.keys() != {"documents"} or not isinstance(frozen["documents"], list) or len(frozen["documents"]) != 64:
        raise ValueError("invalid frozen cohort shape")
    contexts = {x.context_id: x for x in map(medium_validation.validate_context, frozen["documents"])}
    if len(contexts) != 64 or {x.q.bit_length() for x in contexts.values()} != set(range(36, 41)):
        raise ValueError("unexpected context or bit-width coverage")
    primes = sorted({n for ctx in contexts.values() for n in (ctx.p, ctx.q)})
    if len(primes) != 10 or any(any(p % d == 0 for d in range(3, math.isqrt(p) + 1, 2)) for p in primes):
        raise ValueError("independent trial-division cross-check failed")
    units = []
    for identifier in PLANNED:
        ctx = contexts[identifier]
        units.append({"context_id": identifier, "context_sha256": ctx.sha256,
                      "subgroup_bits": ctx.q.bit_length(), "field_bits": ctx.p.bit_length(),
                      "throughput_transitions": 1 << 18, "max_planned_task_billable_seconds": 240})
    proof = {"schema_version": "medium-calibration-qualification.1", "context_qualification": "PASS",
             "cohort_sha256": EXPECTED, "validator_sha256": file_sha256(Path(medium_validation.__file__)),
             "contexts": len(contexts), "exact_prime_cross_checks": len(primes), "planned_a_units": units,
             "worker_runtime_reviewed": False, "aws_reads": 0, "aws_writes": 0}
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    with args.receipt.open("x", encoding="utf-8", newline="\n") as output:
        output.write(json.dumps(proof, sort_keys=True, indent=2) + "\n")
    print(json.dumps(proof, sort_keys=True))


if __name__ == "__main__":
    main()
