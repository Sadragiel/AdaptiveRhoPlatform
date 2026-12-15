"""Reject corrupted Table 4.6 qualification receipts."""
import copy
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from chapter4_full_transition import sha, validate_bit


def run(input_path, observed_path):
    source = Path(input_path).read_bytes()
    fixture = json.loads(source)
    observed = json.loads(Path(observed_path).read_bytes())
    original_hash = sha(source)
    data, _, setup, _ = validate_bit(observed, fixture, "qualification", 127, original_hash)
    assert len(data) == 27 and len(setup) == 9

    def reject(change):
        changed_observed, changed_fixture = copy.deepcopy(observed), copy.deepcopy(fixture)
        change(changed_observed, changed_fixture)
        try:
            validate_bit(changed_observed, changed_fixture, "qualification", 127, original_hash)
        except ValueError:
            return
        raise AssertionError("Corruption accepted")

    reject(lambda report, _: report.update(role="main"))
    reject(lambda report, _: report.update(input_sha256="0"*64))
    reject(lambda _, cohort: cohort["contexts"][0].update(prime_witness=1))
    reject(lambda _, cohort: cohort["contexts"][0]["increments"][0].update(alpha="65521"))
    reject(lambda report, _: report["rows"][0].update(dp_mask=report["rows"][0]["dp_mask"] ^ 1))
    reject(lambda report, _: report["rows"][0].update(a="65521"))
    reject(lambda report, _: report["rows"].__setitem__(1, report["rows"][0]))
    reject(lambda report, _: report["rows"][0].update(elapsed_ticks=0))
    print("9 full transition measurement/export checks passed")


if __name__ == "__main__":
    run(*sys.argv[1:])
