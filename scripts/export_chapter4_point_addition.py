"""Validate independent point-addition evidence and export Chapter 4.5."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
from statistics import fmean, stdev
from tempfile import TemporaryDirectory

BITS = (31, 61, 127, 255)
METHODS = ("weierstrass_affine", "jacobian_mixed", "edwards_affine", "edwards_extended")
DIMENSIONS = {"qualification": (2, 3), "main": (100, 30)}
TITLES = ("Вейєрштрас, афінні", "Якобі, змішані", "Едвардс, афінні", "Едвардс, розширені")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_fixture(fixture, p):
    a, b = int(fixture["a"]), int(fixture["b"])
    if not 0 <= a < p or not 0 <= b < p or (4 * a**3 + 27 * b**2) % p == 0:
        raise ValueError("singular or noncanonical curve")
    points = [tuple(int(fixture[name][key]) for key in ("x", "y")) for name in ("left", "right", "sum")]
    for x, y in points:
        if not 0 <= x < p or not 0 <= y < p or (y * y - x**3 - a * x - b) % p:
            raise ValueError("noncanonical point or wrong curve")
    (x1, y1), (x2, y2), observed = points
    if x1 == x2:
        raise ValueError("isolated addition requires distinct abscissas")
    slope = (y2 - y1) * pow((x2 - x1) % p, -1, p) % p
    x3 = (slope**2 - x1 - x2) % p
    if observed != (x3, (slope * (x1 - x3) - y1) % p):
        raise ValueError("independent point sum mismatch")


def checked_bit(doc, role, bits):
    count, repeats = DIMENSIONS[role]
    if (doc["schema_version"], doc["role"], doc["field_bits"], doc["context_count"], doc["repeats"],
            doc["batch_size"], doc["warmup_batches"]) != ("chapter4-point-addition.1", role, bits, count, repeats, 256, 3):
        raise ValueError("measurement profile mismatch")
    hz = doc["timer_hz"]
    prime = int(doc["prime"])
    if prime.bit_length() != bits or type(hz) is not int or hz <= 0:
        raise ValueError("field or timer mismatch")
    if len(doc["contexts"]) != count or len(doc["rows"]) != count * repeats * len(METHODS):
        raise ValueError("incomplete measurement inventory")
    contexts = set()
    for index, row in enumerate(doc["contexts"]):
        expected_id = f"chapter4-addition-{role}-{bits}-{index:03}"
        if row["index"] != index or row["id"] != expected_id:
            raise ValueError("context identity mismatch")
        check_fixture(row, prime)
        curve = (int(row["a"]), int(row["b"]))
        if curve in contexts:
            raise ValueError("duplicate curve within field")
        contexts.add(curve)

    measurements = {method: [[] for _ in range(count)] for method in METHODS}
    expanded = []
    for position, row in enumerate(doc["rows"]):
        context, offset = divmod(position, repeats * len(METHODS))
        repeat, slot = divmod(offset, len(METHODS))
        method = METHODS[(slot + context + repeat) % len(METHODS)]
        ticks = row["elapsed_ticks"]
        if (row["context"], row["repeat"], row["method"]) != (context, repeat, method):
            raise ValueError("mixed, duplicate or out-of-order paired observations")
        if type(ticks) is not int or ticks <= 0:
            raise ValueError("invalid elapsed ticks")
        ns = ticks / hz * 1_000_000_000 / doc["batch_size"]
        measurements[method][context].append(ns)
        expanded.append({"field_bits": bits, "context_id": doc["contexts"][context]["id"], "repeat": repeat,
                         "method": method, "elapsed_ticks": ticks, "batch_size": doc["batch_size"],
                         "timer_hz": hz, "ns_per_add": ns})
    summary = []
    for method, groups in measurements.items():
        means = [fmean(values) for values in groups]
        summary.append({"field_bits": bits, "method": method, "paired_contexts": count, "paired_repeats": repeats,
                        "mean_ns": fmean(means), "sd_context_mean_ns": stdev(means)})
    return expanded, summary


def write_csv(path, rows):
    with path.open("x", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=tuple(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def export(source, destination, role):
    rows, summary, inputs = [], [], []
    common = None
    for bits in BITS:
        path = source / f"addition-{bits}.json"
        data = path.read_bytes()
        parsed = json.loads(data)
        binding = (parsed["environment"], parsed["code_sha256"], parsed["timer_hz"])
        if common is not None and binding != common:
            raise ValueError("measurements have mixed runtime or code fingerprints")
        common = binding
        raw, aggregate = checked_bit(parsed, role, bits)
        rows.extend(raw)
        summary.extend(aggregate)
        inputs.append({"name": path.name, "sha256": digest(data)})
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="chapter4-45-", dir=destination.parent) as directory:
        staged = Path(directory) / "export"
        staged.mkdir()
        write_csv(staged / "point-addition-raw.csv", rows)
        write_csv(staged / "table-4.5.csv", summary)
        latex = [r"\begin{tabular}{r" + "r" * len(TITLES) + "}", r"\hline",
                 "Модуль, біт & " + " & ".join(TITLES) + r" \\", r"\hline"]
        for bits in BITS:
            cells = [str(bits), *(f"{row['mean_ns']:.2f}".replace(".", ",") for row in summary if row["field_bits"] == bits)]
            latex.append(" & ".join(cells) + r" \\")
        latex.extend([r"\hline", r"\end{tabular}"])
        (staged / "table-4.5.tex").write_text("\n".join(latex) + "\n", encoding="utf-8")
        report = {"schema": "chapter4-table-4.5.1", "role": role, "contexts": len(BITS) * DIMENSIONS[role][0],
                  "observations": len(rows), "aggregation": "mean of per-context mean ns",
                  "environment": common[0], "code_sha256": common[1], "timer_hz": common[2],
                  "inputs": inputs, "exporter_sha256": digest(Path(__file__).read_bytes()),
                  "outputs": {p.name: digest(p.read_bytes()) for p in sorted(staged.iterdir())}}
        (staged / "manifest.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        staged.rename(destination)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=DIMENSIONS)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print(json.dumps(export(args.source, args.destination, args.role)))


if __name__ == "__main__":
    main()
