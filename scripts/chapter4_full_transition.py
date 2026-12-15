"""Prepare certified synthetic fields and verify/export Table 4.6 locally."""
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
from statistics import fmean, stdev
from tempfile import TemporaryDirectory

from adaptive_rho.spectral.evaluator import add, multiply, tag

BITS = (31, 61, 127, 255)
FACTORS = {127: 89, 255: 127}
ORDER = 65_521
MODES = ("AffineWeierstrass", "JacobianWeierstrass", "ExtendedEdwards")
ROLES = {"qualification": (3, 3), "main": (100, 30)}
BATCH = 8


def sha(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(doc):
    return (json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def trial_prime(n):
    return n >= 2 and (n == 2 or n % 2 == 1 and all(n % i for i in range(3, math.isqrt(n) + 1, 2)))


def prime64(n):
    if not 2 <= n < 1 << 64 or n % 2 == 0:
        return n == 2
    odd, exponent = n - 1, 0
    while odd % 2 == 0:
        odd //= 2
        exponent += 1
    for witness in (2, 325, 9375, 28178, 450775, 9780504, 1795265022):
        if witness % n == 0:
            continue
        x = pow(witness, odd, n)
        if x in (1, n - 1):
            continue
        for _ in range(1, exponent):
            x = x * x % n
            if x == n - 1:
                break
        else:
            return False
    return True


def mersenne(exponent):
    prime = (1 << exponent) - 1
    residue = 4
    for _ in range(exponent - 2):
        residue = (residue * residue - 2) % prime
    if residue != 0:
        raise ValueError("Lucas–Lehmer check rejected a fixed certificate factor")
    return prime


def verify_prime(p, bits, witness, factor):
    if p.bit_length() != bits or p % 8 != 7:
        raise ValueError("Wrong field width or residue")
    if factor is None:
        if witness is not None or not (trial_prime(p) if bits == 31 else prime64(p)):
            raise ValueError("Unverified small prime")
    elif (type(witness) is not int or not 2 <= witness < p or (p - 1) % factor or
          (2 * factor) ** 2 <= p or pow(witness, p - 1, p) != 1 or
          math.gcd(pow(witness, (p - 1) // factor, p) - 1, p) != 1):
        raise ValueError("Invalid Pocklington certificate")
    # For factor 2 the witness p-1 works because (p-1)/2 is odd and p is odd.


def deterministic(key, label, index):
    return int(sha(f"{key}|{label}|{index}".encode()), 16)


def choose_prime(key, bits, factor, used):
    stride = 8 * ORDER
    residue = -1
    if factor is not None:
        residue += stride * (2 * pow(stride, -1, factor) % factor)
        stride *= factor
    low = ((1 << (bits - 1)) - residue + stride - 1) // stride
    high = ((1 << bits) - 1 - residue) // stride
    if high < low:
        raise ValueError("No candidate interval")
    start = deterministic(key, "prime", 0) % (high - low + 1)
    for scan in range(min(high - low + 1, 8192)):
        p = residue + stride * (low + (start + scan) % (high - low + 1))
        if p in used or (p + 1) // ORDER % ORDER == 0:
            continue
        if factor is None:
            if not (trial_prime(p) if bits == 31 else prime64(p)):
                continue
            return p, None
        if not any(p % small == 0 for small in (3, 5, 7, 11, 13, 17, 19, 23, 29, 31)) and pow(2, p - 1, p) == 1:
            if math.gcd(pow(2, (p - 1) // factor, p) - 1, p) == 1:
                verify_prime(p, bits, 2, factor)
                return p, 2
    raise ValueError(f"Prime fixture search exhausted: {key}")


def subgroup_point(key, label, p):
    cofactor = (p + 1) // ORDER
    for trial in range(256):
        x = deterministic(key, label, trial) % p
        rhs = (x**3 + x) % p
        y = pow(rhs, (p + 1) // 4, p)
        if y * y % p == rhs:
            point = multiply((x, y), cofactor, p, 1)
            if point is not None:
                return point
    raise ValueError(f"No subgroup point: {key}/{label}")


def as_document(point):
    return None if point is None else {"x": str(point[0]), "y": str(point[1])}


def read_point(point):
    return None if point is None else (int(point["x"]), int(point["y"]))


def prepare(role, output):
    if not trial_prime(ORDER):
        raise ValueError("Invalid common prime order")
    output.mkdir(parents=True)
    count, _ = ROLES[role]
    for bits in BITS:
        factor = mersenne(FACTORS[bits]) if bits in FACTORS else None
        used = set()
        fixtures = []
        for index in range(count):
            key = f"chapter4-transition-{role}-{bits}-{index:03}"
            p, witness = choose_prime(key, bits, factor, used)
            used.add(p)
            generator, target = (subgroup_point(key, label, p) for label in ("generator", "target"))
            increments, seen = [], set()
            for attempt in range(256):
                a = deterministic(key, "increment_a", attempt) % ORDER
                b = deterministic(key, "increment_b", attempt) % ORDER
                point = add(multiply(generator, a, p, 1), multiply(target, b, p, 1), p, 1)
                if point is None or point in seen or (point[0], -point[1] % p) in seen:
                    continue
                seen.add(point)
                increments.append({"alpha": str(a), "beta": str(b), "point": as_document(point)})
                if len(increments) == 8:
                    break
            if len(increments) != 8:
                raise ValueError("Could not build eight distinct paired increments")
            fixture = {"index": index, "id": key, "p": str(p), "q": str(ORDER), "prime_witness": witness,
                       "generator": as_document(generator), "target": as_document(target),
                       "start_a": str(deterministic(key, "start_a", 0) % ORDER),
                       "start_b": str(deterministic(key, "start_b", 0) % ORDER), "increments": increments}
            if role == "qualification" and index == 0:
                runtime = verify_fixture(fixture, bits, factor)
                for attempt in range(512):
                    fixture["start_a"] = str(deterministic(key, "dp_positive_a", attempt) % ORDER)
                    fixture["start_b"] = str(deterministic(key, "dp_positive_b", attempt) % ORDER)
                    if expected_state(fixture, runtime, 0)[-1]:
                        break
                else:
                    raise ValueError("Failed to cover the positive DP branch in qualification")
            fixtures.append(fixture)
        (output / f"fixtures-{bits}.json").write_bytes(json_bytes({
            "schema_version": "chapter4-transition-fixtures.1", "role": role, "field_bits": bits, "contexts": fixtures,
        }))


def verify_fixture(fixture, bits, factor):
    p, q = int(fixture["p"]), int(fixture["q"])
    verify_prime(p, bits, fixture["prime_witness"], factor)
    if q != ORDER or (p + 1) % q or (p + 1) // q % q == 0 or len(fixture["increments"]) != 8:
        raise ValueError("Unexpected subgroup contract")
    g = read_point(fixture["generator"])
    target = read_point(fixture["target"])
    for point in (g, target):
        x, y = point
        if not 0 <= x < p or not 0 <= y < p or (y*y-x**3-x) % p or multiply(point, q, p, 1) is not None:
            raise ValueError("Invalid public subgroup point")
    increments = []
    for item in fixture["increments"]:
        a, b = int(item["alpha"]), int(item["beta"])
        point = read_point(item["point"])
        if (not 0 <= a < q or not 0 <= b < q or point is None or
                add(multiply(g, a, p, 1), multiply(target, b, p, 1), p, 1) != point):
            raise ValueError("Invalid increment equation")
        increments.append((a, b, point))
    if len({x for _, _, (x, _) in increments}) != 8:
        raise ValueError("Inverse or duplicate increment in paired pool")
    return p, q, g, target, increments


def expected_state(fixture, runtime, repeat):
    p, q, generator, target, increments = runtime
    a = (int(fixture["start_a"]) + 73 * repeat) % q
    b = (int(fixture["start_b"]) + 149 * repeat) % q
    state = add(multiply(generator, a, p, 1), multiply(target, b, p, 1), p, 1)
    mask = 0
    for step in range(BATCH):
        idx = tag(state, 8)
        da, db, increment = increments[idx]
        state = add(state, increment, p, 1)
        a, b = (a + da) % q, (b + db) % q
        if state is not None:
            x = state[0]
            if hashlib.sha256(x.to_bytes(max(1, (x.bit_length() + 7) // 8), "big")).digest()[0] == 0:
                mask |= 1 << step
    return (as_document(state), str(a), str(b), idx, mask)


def validate_bit(doc, cohort, role, bits, fixture_sha):
    count, repeats = ROLES[role]
    if (doc["schema_version"], doc["role"], doc["field_bits"], doc["input_sha256"], doc["context_count"],
            doc["repeats"], doc["batch_size"], doc["distinguished_bits"], doc["warmup_batches"]) != (
            "chapter4-full-transition.1", role, bits, fixture_sha, count, repeats, BATCH, 8, 3):
        raise ValueError("Wrong transition measurement profile")
    hz = doc["timer_hz"]
    if type(hz) is not int or hz <= 0 or len(doc["rows"]) != count * repeats * len(MODES):
        raise ValueError("Invalid clock or incomplete timing inventory")
    if (cohort["schema_version"], cohort["role"], cohort["field_bits"], len(cohort["contexts"])) != (
            "chapter4-transition-fixtures.1", role, bits, count):
        raise ValueError("Wrong fixture profile")
    setups = {(r["context"], r["method"]): r for r in doc["setups"]}
    if len(setups) != count * len(MODES) or len(doc["setups"]) != len(setups):
        raise ValueError("Missing or duplicate setup observations")
    factor = mersenne(FACTORS[bits]) if bits in FACTORS else None
    expanded, setup_rows, observed_primes = [], [], set()
    by_mode = {mode: [] for mode in MODES}
    hits = 0
    for context, fixture in enumerate(cohort["contexts"]):
        if fixture["index"] != context or fixture["id"] != f"chapter4-transition-{role}-{bits}-{context:03}":
            raise ValueError("Unexpected fixture order or identity")
        values = verify_fixture(fixture, bits, factor)
        if values[0] in observed_primes:
            raise ValueError("Duplicate field in cohort")
        observed_primes.add(values[0])
        observations = {m: [] for m in MODES}
        for mode in MODES:
            setup = setups[context, mode]
            times = setup["kernel_setup_ticks"]
            if len(setup["configuration_hash"]) != 71 or not setup["configuration_hash"].startswith("sha256:") or len(times) != 3 or any(
                    type(t) is not int or t <= 0 for t in times):
                raise ValueError("Invalid kernel setup evidence")
            setup_rows.append({"field_bits": bits, "context_id": fixture["id"], "method": mode,
                               "configuration_hash": setup["configuration_hash"],
                               **{f"setup_ticks_{i+1}": t for i, t in enumerate(times)}, "timer_hz": hz})
        for repeat in range(repeats):
            expected = expected_state(fixture, values, repeat)
            hits += expected[-1].bit_count()
            for slot in range(len(MODES)):
                pos = (context * repeats + repeat) * len(MODES) + slot
                mode = MODES[(slot + context + repeat) % len(MODES)]
                row = doc["rows"][pos]
                if (row["context"], row["repeat"], row["method"]) != (context, repeat, mode) or tuple(
                        row[key] for key in ("last_point", "a", "b", "increment", "dp_mask")) != expected:
                    raise ValueError("Different trajectory, DP mask or paired observation")
                ticks = row["elapsed_ticks"]
                if type(ticks) is not int or ticks <= 0:
                    raise ValueError("Invalid elapsed ticks")
                us = ticks / hz * 1_000_000 / BATCH
                observations[mode].append(us)
                expanded.append({"field_bits": bits, "subgroup_bits": ORDER.bit_length(),
                                 "context_id": fixture["id"], "repeat": repeat, "method": mode,
                                 "elapsed_ticks": ticks, "batch_size": BATCH, "timer_hz": hz, "dp_mask": row["dp_mask"],
                                 "us_per_transition": us, "configuration_hash": setups[context, mode]["configuration_hash"]})
        for mode, measures in observations.items():
            by_mode[mode].append(fmean(measures))
    summaries = [{"field_bits": bits, "subgroup_bits": ORDER.bit_length(), "method": mode,
                  "contexts": count, "paired_repeats": repeats, "mean_us": fmean(means),
                  "sd_context_mean_us": stdev(means), "thousand_steps_per_second": 1000 / fmean(means)}
                 for mode, means in by_mode.items()]
    return expanded, summaries, setup_rows, hits


def write_csv(path, rows):
    with path.open("x", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=tuple(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def export(role, fixtures, source, output):
    all_rows, all_summary, all_setup, inputs = [], [], [], []
    common = None
    hits = 0
    for bits in BITS:
        f = fixtures / f"fixtures-{bits}.json"
        s = source / f"transition-{bits}.json"
        fixture, timing = f.read_bytes(), s.read_bytes()
        doc = json.loads(timing)
        binding = (doc["environment"], doc["code_sha256"], doc["timer_hz"])
        if common is not None and common != binding:
            raise ValueError("Mixed binaries, environment or timer")
        common = binding
        rows, summary, setups, count = validate_bit(doc, json.loads(fixture), role, bits, sha(fixture))
        all_rows.extend(rows)
        all_summary.extend(summary)
        all_setup.extend(setups)
        hits += count
        inputs.append({"field_bits": bits, "fixture_sha256": sha(fixture), "timing_sha256": sha(timing)})
    if not 0 < hits < len(all_rows) // len(MODES) * BATCH:
        raise ValueError("Qualification needs observed distinguished and ordinary steps")
    if output.exists():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="chapter4-46-", dir=output.parent) as store:
        stage = Path(store) / "export"
        stage.mkdir()
        write_csv(stage / "transitions-raw.csv", all_rows)
        write_csv(stage / "kernel-setup-raw.csv", all_setup)
        write_csv(stage / "table-4.6.csv", all_summary)
        lines = [r"\begin{tabular}{rrrrrrr}", r"\hline",
                 "Модуль, біт & Вейєрштрас, мкс & Якобі, мкс & Едвардс, мкс & "
                 r"Вейєрштрас, тис./с & Якобі, тис./с & Едвардс, тис./с \\", r"\hline"]
        for bits in BITS:
            mode_rows = [row for row in all_summary if row["field_bits"] == bits]
            numbers = [f"{row[key]:.4f}".replace(".", ",") for key in ("mean_us", "thousand_steps_per_second") for row in mode_rows]
            lines.append(" & ".join([str(bits), *numbers]) + r" \\")
        lines.extend([r"\hline", r"\end{tabular}"])
        (stage / "table-4.6.tex").write_text("\n".join(lines) + "\n", encoding="utf-8")
        report = {"schema": "chapter4-table-4.6.1", "role": role,
                  "contexts": len(BITS) * ROLES[role][0], "observations": len(all_rows),
                  "verified_paired_batches": len(all_rows) // len(MODES), "verified_paired_dp_hits": hits,
                  "field_family": "y^2=x^3+x over certified primes p=7 mod 8",
                  "subgroup_order": ORDER, "timed_scope": "canonical Advance followed by DP for every transition",
                  "setup_scope": "kernel construction including shared validation and increment precomputation",
                  "environment": common[0], "code_sha256": common[1], "timer_hz": common[2],
                  "inputs": inputs, "exporter_sha256": sha(Path(__file__).read_bytes()),
                  "outputs": {path.name: sha(path.read_bytes()) for path in sorted(stage.iterdir())}}
        (stage / "manifest.json").write_bytes(json_bytes(report))
        stage.rename(output)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=ROLES)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.source is None and args.output is None:
        prepare(args.role, args.fixtures)
    elif args.source is not None and args.output is not None:
        print(json.dumps(export(args.role, args.fixtures, args.source, args.output)))
    else:
        parser.error("Provide both --source and --output for export.")


if __name__ == "__main__":
    main()
