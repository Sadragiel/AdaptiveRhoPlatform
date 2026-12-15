"""Generate reference phase outputs on the exact prior calibration contexts."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

from adaptive_rho.spectral.pipeline import canonical_bytes
from qualify_phase_lifecycle import run_trial


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bits", type=int, choices=(36, 40))
    parser.add_argument("source", type=Path)
    parser.add_argument("expected_source_sha256")
    args = parser.parse_args()
    raw = args.source.read_bytes()
    if "sha256:" + sha256(raw).hexdigest() != args.expected_source_sha256:
        raise ValueError("Calibration input differs from the approved artifact")
    source = json.loads(raw)
    if int(source["context"]["subgroup_order"]).bit_length() != args.bits:
        raise ValueError("Unexpected qualification subgroup size")
    seed = sha256(f"chapter4-ecs-reuse-qualification-v1:{args.expected_source_sha256}".encode()).digest()
    common = source | {"seed": str(int.from_bytes(seed, "big"))}
    trials = {}
    for mode in ("static-2", "scheduled-1-2-1"):
        payload = common | {"treatment": mode}
        trial = run_trial(mode, payload, 8, 12288, "")
        trials[mode] = {"input": payload, "trial": trial}
    if trials["static-2"]["trial"]["tally"] != trials["scheduled-1-2-1"]["trial"]["tally"]:
        raise ValueError("Unequal work between qualification profiles")
    sys.stdout.buffer.write(canonical_bytes({"bits": args.bits, "source_sha256": args.expected_source_sha256,
                                            "scope": "isolated local processes", "trials": trials}))


if __name__ == "__main__":
    main()
