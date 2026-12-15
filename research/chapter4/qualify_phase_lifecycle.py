"""Exercise the measured phase boundary with actual isolated worker processes."""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from multiprocessing import get_context
from pathlib import Path
import sys
import time

from adaptive_rho.spectral.pipeline import canonical_bytes
from fixed_work_shard import PATTERNS, run as fixed_shard
from medium_package_probe import CONFIGS, MODEL_HASH, load_model, valid_shard

SCHEMA = "chapter4-local-phase-lifecycle.1"
JOIN_TIMEOUT_S = 12


def digest(data):
    return "sha256:" + sha256(data).hexdigest()


def serve(connection, lane, configuration, model):
    try:
        if configuration == "full":
            load_model(model)
        connection.send(("ready", time.perf_counter_ns()))
        expected_phase = None
        while True:
            command = connection.recv()
            if command is None:
                return
            phase, payload, cutoff, maximum, release_at = command
            if expected_phase is not None and phase != expected_phase:
                raise ValueError("Repeated or out-of-order phase")
            expected_phase = phase + 1
            time.sleep(max(0, (release_at - time.perf_counter_ns()) / 1e9))
            began = time.perf_counter_ns()
            if configuration in PATTERNS:
                result = fixed_shard(payload, phase, lane)
            else:
                result = valid_shard(payload["documents"], configuration, payload["seed"], cutoff, maximum)
            connection.send(("complete", phase, began, time.perf_counter_ns(), result))
    finally:
        connection.close()


def receive(worker, until_ns):
    wait = max(0, (until_ns - time.perf_counter_ns()) / 1e9)
    if not worker["pipe"].poll(wait):
        raise TimeoutError("Worker did not acknowledge the phase")
    return worker["pipe"].recv()


def run_trial(method, payload, seconds, maximum, model):
    process_context = get_context("spawn")
    pattern = PATTERNS.get(method, ((16, 1), (32, 2), (16, 1))
                           if method in ("adaptive_dp", "full") else ((16, 2), (32, 2), (16, 2)))
    workers, roster_events, phases = {}, [], []
    trial_started = time.perf_counter_ns()
    deadline = trial_started + seconds * 10**9

    def record(action, lane, pid, status=None):
        roster_events.append({"action": action, "lane": lane, "pid": pid,
                              "at_ns": time.perf_counter_ns(), "exit_code": status})

    def start(lane):
        parent, child = process_context.Pipe()
        process = process_context.Process(target=serve, args=(child, lane, method, model))
        process.start()
        child.close()
        workers[lane] = {"process": process, "pipe": parent}
        record("start", lane, process.pid)
        ready = receive(workers[lane], time.perf_counter_ns() + 30 * 10**9)
        if ready[0] != "ready":
            raise RuntimeError("Worker not ready")

    def stop(lane):
        entry = workers[lane]
        process = entry["process"]
        entry["pipe"].send(None)
        process.join(JOIN_TIMEOUT_S)
        if process.exitcode != 0:
            raise RuntimeError("Worker failed to stop cleanly")
        record("stop", lane, process.pid, process.exitcode)
        entry["pipe"].close()
        process.close()
        del workers[lane]

    try:
        offset = 0
        for phase, (width, count) in enumerate(pattern):
            for lane in sorted(set(workers) - set(range(count)), reverse=True):
                stop(lane)
            for lane in sorted(set(range(count)) - set(workers)):
                start(lane)
            release = time.perf_counter_ns() + 30_000_000
            for lane, entry in workers.items():
                data = (payload if method in PATTERNS else
                        {"seed": int(payload["seed"]), "documents": payload["documents"][offset + lane:offset + width:count]})
                entry["pipe"].send((phase, data, deadline, maximum, release))
            acknowledgements = []
            for lane, entry in sorted(workers.items()):
                ack, index, began, finished, result = receive(entry, max(deadline, release) + 30 * 10**9)
                if ack != "complete" or index != phase or not release <= began <= finished:
                    raise RuntimeError("Invalid acknowledgement or phase timestamps")
                acknowledgements.append({"lane": lane, "pid": entry["process"].pid, "started_ns": began,
                                         "finished_ns": finished, "result": result})
            phases.append({"index": phase, "release_ns": release, "accepted_ns": time.perf_counter_ns(),
                           "width": width, "workers": acknowledgements})
            offset += width
        for lane in sorted(workers, reverse=True):
            stop(lane)
    finally:
        for entry in workers.values():
            process = entry["process"]
            if process.is_alive():
                process.kill()
            process.join(JOIN_TIMEOUT_S)
            entry["pipe"].close()
    if offset != 64:
        raise RuntimeError("The phase inventory must contain 64 tasks or segments")
    work = [entry["result"] for phase in phases for entry in phase["workers"]]
    if method in PATTERNS:
        rows = sorted((row for shard in work for row in shard["rows"]), key=lambda row: row[0])
        tally = {"transitions": sum(row[1] for row in rows), "rows_sha256": digest(canonical_bytes(rows))}
    else:
        rows = [row for shard in work for row in shard["tasks"]]
        tally = dict(Counter(row["status"] for row in rows))
    if len(rows) != 64:
        raise RuntimeError("Some of the 64 outputs are missing")
    return {"method": method, "start_ns": trial_started, "end_ns": time.perf_counter_ns(),
            "deadline_ns": deadline, "phases": phases, "roster_events": roster_events, "tally": tally}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("load", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("seed")
    parser.add_argument("--seconds", type=int, default=8, choices=range(1, 601), metavar="1..600")
    parser.add_argument("--maximum-transitions", type=int, default=12_288)
    parser.add_argument("--mode", action="append", choices=("static-2", "scheduled-1-2-1", *CONFIGS))
    args = parser.parse_args()
    raw = args.load.read_bytes()
    bundle = json.loads(raw)
    if canonical_bytes(bundle) != raw or len(bundle["documents"]) != 64:
        raise ValueError("Use the frozen 64-context condition file")
    documents = bundle["documents"]
    if len({doc["context_id"] for doc in documents}) != 64 or not 0 <= int(args.seed) < 2**256:
        raise ValueError("Context IDs or paired seed differ")
    args.model = args.model.resolve()
    if digest(args.model.read_bytes()) != "sha256:" + MODEL_HASH or not 0 <= args.maximum_transitions <= 100_000_000:
        raise ValueError("Model digest or transition limit differs")
    common = {"seed": args.seed, "documents": documents}
    fixed = {"condition": bundle["condition"], "context": documents[int(args.seed) % 64],
             "input_sha256": digest(raw), "repeat": 0, "schema": "chapter4-cloud-fixed-work-shard.1"}
    methods = args.mode or ("static-2", "scheduled-1-2-1", *CONFIGS)
    results = [run_trial(method, (fixed | {"seed": args.seed, "treatment": method}) if method in PATTERNS else common,
                         args.seconds, args.maximum_transitions, str(args.model)) for method in methods]
    sys.stdout.buffer.write(canonical_bytes({"schema": SCHEMA, "scope": "local qualification only", "seed": args.seed,
                          "input_sha256": digest(raw), "model_sha256": "sha256:" + MODEL_HASH,
                          "seconds": args.seconds, "maximum_transitions": args.maximum_transitions, "trials": results}))


if __name__ == "__main__":
    main()
