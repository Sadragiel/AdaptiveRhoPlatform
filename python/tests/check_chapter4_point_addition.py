"""Boundary checks against real point-addition qualification evidence."""
import copy
import importlib.util
import json
from pathlib import Path
import sys

module_path = Path(__file__).resolve().parents[2] / "scripts" / "export_chapter4_point_addition.py"
spec = importlib.util.spec_from_file_location("chapter4_addition_export", module_path)
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)


def must_reject(doc, change):
    bad = copy.deepcopy(doc)
    change(bad)
    try:
        exporter.checked_bit(bad, "qualification", 31)
    except ValueError:
        return
    raise AssertionError("corruption was accepted")


if __name__ == "__main__":
    doc = json.loads(Path(sys.argv[1]).read_bytes())
    rows, summary = exporter.checked_bit(doc, "qualification", 31)
    assert len(rows) == 24 and len(summary) == 4
    must_reject(doc, lambda d: d.update(role="main"))
    must_reject(doc, lambda d: d["rows"].pop())
    must_reject(doc, lambda d: d["rows"].__setitem__(1, d["rows"][0]))
    must_reject(doc, lambda d: d["rows"][0].update(elapsed_ticks=0))
    must_reject(doc, lambda d: d["contexts"][0]["sum"].update(x="0"))
    must_reject(doc, lambda d: d["contexts"][1].update(id=d["contexts"][0]["id"]))
    print("7 point-addition export checks passed")
