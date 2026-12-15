"""Check worker lifecycle, 64-slot coverage, and arithmetic outside the controller."""
from collections import Counter
import copy
from hashlib import sha256
import json
import math
from pathlib import Path
import sys

repo, protocol, captures = map(Path, sys.argv[1:4])
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
from adaptive_rho.spectral.pipeline import canonical_bytes
from verify_chapter4_local_series import reference_mul, validate_fixed

WIDTHS = (16, 32, 16)
CONFIGS = ("baseline", "spectral", "arithmetic_walk", "static_dp", "adaptive_dp", "full")
SCHEDULED = {"scheduled-1-2-1", "adaptive_dp", "full"}
FIXED = {"static-2", "scheduled-1-2-1"}
STATUS = {"solved", "timeout", "work_limit", "uninformative", "selection_failed"}


def digest(blob):
    return "sha256:" + sha256(blob).hexdigest()


def check_trial(trial, docs, seed, seconds, maximum):
    method = trial["method"]
    assert method in FIXED or method in CONFIGS
    profile = (1, 2, 1) if method in SCHEDULED else (2, 2, 2)
    starts, stops, active = {}, {}, {}
    last_at = trial["start_ns"]
    events = trial["roster_events"]
    for event in events:
        lane, pid, at = event["lane"], event["pid"], event["at_ns"]
        assert lane in (0, 1) and pid > 0 and last_at <= at <= trial["end_ns"]
        last_at = at
        if event["action"] == "start":
            assert pid not in starts and lane not in active and event["exit_code"] is None
            starts[pid], active[lane] = at, pid
        else:
            assert event["action"] == "stop" and active.pop(lane) == pid and event["exit_code"] == 0
            stops[pid] = at
        assert len(active) <= 2
    assert not active and len(starts) == len(stops) == 2 and starts.keys() == stops.keys()
    assert trial["deadline_ns"] - trial["start_ns"] == seconds * 10**9
    assert len(trial["phases"]) == 3
    offset, previous, expected_primary = 0, trial["start_ns"], None
    merged = []
    primary, secondary = (), ()
    for index, (stage, width, quantity) in enumerate(zip(trial["phases"], WIDTHS, profile, strict=True)):
        release, accepted = stage["release_ns"], stage["accepted_ns"]
        assert stage["index"] == index and stage["width"] == width and previous <= release < accepted
        assert len(stage["workers"]) == quantity
        actual_workers = {pid for pid, began in starts.items() if began <= release < stops[pid]}
        expected_workers = {worker["pid"] for worker in stage["workers"]}
        assert expected_workers == actual_workers
        for lane, worker in enumerate(stage["workers"]):
            pid = worker["pid"]
            assert worker["lane"] == lane and release <= worker["started_ns"] <= worker["finished_ns"] <= accepted
            if lane == 0:
                assert expected_primary is None or expected_primary == pid
                expected_primary = pid
                primary += (pid,)
            else:
                secondary += (pid,)
            result = worker["result"]
            if method in FIXED:
                rows = result["rows"]
                assert [row[0] for row in rows] == list(range(offset + lane, offset + width, quantity))
                assert all(row[1] == 192 for row in rows)
                assert digest(canonical_bytes(rows)) == result["rows_sha256"]
            else:
                rows = result["tasks"]
                expected_docs = docs[offset + lane:offset + width:quantity]
                assert [row["context_id"] for row in rows] == [doc["context_id"] for doc in expected_docs]
                assert result["worker_peak_rss_bytes"] > 0 and result["worker_elapsed_ns"] > 0
                for row, doc in zip(rows, expected_docs, strict=True):
                    status, answer = row["status"], row["answer"]
                    assert status in STATUS and 0 <= row["dp_hits"] <= row["transitions"]
                    cap = 8 * math.isqrt(int(doc["subgroup_order"]))
                    assert row["transitions"] <= (min(cap, maximum) if maximum else cap)
                    if status == "solved":
                        generator, target = (tuple(int(doc[key][coord]) for coord in ("x","y")) for key in ("generator","target"))
                        assert type(answer) is int and 0 <= answer < int(doc["subgroup_order"])
                        assert reference_mul(generator, answer, int(doc["modulus"]), 1) == target
                    else:
                        assert answer is None
            merged.extend(rows)
        offset += width
        previous = accepted
    assert previous < trial["end_ns"] and offset == len(merged) == 64
    if method in SCHEDULED:
        [secondary_pid] = secondary
        head, middle, tail = trial["phases"]
        assert head["accepted_ns"] <= starts[secondary_pid] < middle["release_ns"]
        assert middle["accepted_ns"] <= stops[secondary_pid] < tail["release_ns"]
    else:
        assert len(set(secondary)) == 1
    if method in FIXED:
        rows = sorted(merged, key=lambda row: row[0])
        validate_fixed(rows, docs[int(seed) % 64], int(seed), 192)
        assert trial["tally"] == {"transitions": 12_288, "rows_sha256": digest(canonical_bytes(rows))}
    else:
        assert {row["context_id"] for row in merged} == {doc["context_id"] for doc in docs}
        assert dict(Counter(row["status"] for row in merged)) == trial["tally"]
    return {"profile": list(profile), "rows": len(merged), "distinct_processes": len(starts),
            "tally": trial["tally"], "max_finished_rss_bytes": max(
              (entry["result"].get("worker_peak_rss_bytes", 0) for stage in trial["phases"] for entry in stage["workers"]),
              default=0)}


evidence = []
bits = set()
for n, filename in [(0, "condition-0.json"), (1, "condition-1.json"), (2, "condition-2.json"),
                    (2, "condition-2-deadline.json")]:
    raw = (protocol / f"condition-{n:02}.json").read_bytes()
    docs = json.loads(raw)["documents"]
    bits.update(int(doc["subgroup_order"]).bit_length() for doc in docs)
    path = captures / filename
    artifact = path.read_bytes()
    experiment = json.loads(artifact)
    assert experiment["input_sha256"] == digest(raw)
    results = {trial["method"]: check_trial(trial, docs, experiment["seed"], experiment["seconds"],
                                           experiment["maximum_transitions"]) for trial in experiment["trials"]}
    assert results.keys() == FIXED | set(CONFIGS)
    assert results["static-2"]["tally"] == results["scheduled-1-2-1"]["tally"]
    if experiment["seconds"] == 1:
        assert any(results[method]["tally"].get("timeout", 0) for method in CONFIGS)
    evidence.append({"condition": n, "file": filename, "sha256": digest(artifact), "seconds": experiment["seconds"],
                     "results": results})

def rejects(trial, label):
    try:
        check_trial(trial, docs, experiment["seed"], experiment["seconds"], experiment["maximum_transitions"])
    except AssertionError:
        return label
    raise AssertionError(f"Corrupt record was accepted: {label}")


broken = copy.deepcopy(next(t for t in experiment["trials"] if t["method"] == "scheduled-1-2-1"))
broken["roster_events"].pop(2)
negative = [rejects(broken, "missing stop acknowledgement rejected")]

package = next(t for t in experiment["trials"] if t["method"] == "full")
broken = copy.deepcopy(package)
rows = broken["phases"][0]["workers"][0]["result"]["tasks"]
rows[1]["context_id"] = rows[0]["context_id"]
negative.append(rejects(broken, "duplicated context result rejected"))

broken = copy.deepcopy(package)
first = broken["phases"][0]["workers"][0]["result"]["tasks"][0]
first.update(status="solved", answer=-1)
negative.append(rejects(broken, "invalid accepted scalar rejected"))

assert bits == set(range(36, 41)), "Qualification loads do not cover all planned subgroup sizes"
summary = {"status": "PASS", "scope": "local process lifecycle; no ECS transport", "cases": evidence,
           "package_records": sum(len(CONFIGS) * 64 for _ in evidence),
           "fixed_segments": sum(len(FIXED) * 64 for _ in evidence),
           "subgroup_bits": sorted(bits),
           "negative_cases": negative}
full_capture = captures / "condition-2-full-600.json"
if full_capture.exists():
    full_raw = full_capture.read_bytes()
    full = json.loads(full_raw)
    assert full["input_sha256"] == digest((protocol / "condition-02.json").read_bytes())
    assert full["seconds"] == 600 and full["maximum_transitions"] == 0
    trial, = full["trials"]
    assert trial["method"] == "full"
    summary["full_deadline_control"] = {
        "sha256": digest(full_raw), "seconds": 600,
        "result": check_trial(trial, docs, full["seed"], full["seconds"], full["maximum_transitions"]),
    }
    summary["package_records"] += 64
(captures / "independent-readback.json").write_bytes(canonical_bytes(summary))
print(json.dumps({"status": "PASS", "fixed_segments": summary["fixed_segments"],
                  "package_records": summary["package_records"], "executions": len(evidence) * 8}))
