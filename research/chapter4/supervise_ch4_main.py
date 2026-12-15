"""Keep the Chapter 4 runner available after a local interruption on Windows."""
import argparse
from contextlib import contextmanager
import ctypes
from datetime import datetime, timezone
import json
import msvcrt
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from archive_ch4_broker_qualification import HERE, PACKAGE, TRANSIENT_READ_ERRORS, aws
from chapter4_main_order import ordered_main_runs, terminal_workflow_for_evidence
from chapter4_start_preflight import _item
from make_template import CONTROL, WORKFLOW
from run_ch4_main_fixed_series import OUT
from run_study import study_environment


TECHNICAL = HERE / "technical"
DRIVER = "continue_ch4_repaired_main.py"
RUNNERS = (
    DRIVER, "continue_ch4_study.py", "run_ch4_main_fixed_series.py",
    "run_ch4_main_s8_series.py", "run_ch4_s8_recovery.py",
)
TERMINAL = {"SUCCEEDED", "FAILED", "TIMED_OUT", "ABORTED"}
SSO_EXPIRED = "Error when retrieving token from sso: Token has expired and refresh failed"


def emit(status, **data):
    print(json.dumps({"at": datetime.now(timezone.utc).isoformat(), "status": status, **data}), flush=True)


@contextmanager
def exclusive_supervision():
    with (TECHNICAL / "ch4-main-supervisor.lock").open("a+b") as lock:
        if lock.tell() == 0:
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def runners():
    script = (
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; "
        "@(Get-CimInstance -ClassName Win32_Process -Filter \"Name = 'python.exe'\" | "
        "Select-Object ProcessId,CommandLine) | ConvertTo-Json -Compress"
    )
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                            capture_output=True, check=True, text=True, encoding="utf-8",
                            creationflags=subprocess.CREATE_NO_WINDOW, timeout=30)
    processes = json.loads(result.stdout) if result.stdout.strip() else []
    if isinstance(processes, dict):
        processes = [processes]
    matches = []
    for proc in processes:
        command = (proc["CommandLine"] or "").replace("/", "\\").casefold()
        if any(re.search(re.escape(str(HERE / script).casefold()) + r'(?:"|\s|$)', command)
               for script in RUNNERS):
            matches.append(proc["ProcessId"])
    return sorted(matches)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def journal_home(experiment, row):
    root = TECHNICAL / "ch4-main-s8-aws" if row["kind"] == "S8" else OUT
    return root / experiment


def proof_workflow(experiment, row, home):
    proof = json.loads((home / "verified.json").read_bytes())
    require(proof["experiment"] == experiment, f"Result identity differs: {experiment}")
    if row["kind"] == "S8":
        terminal = json.loads((home / "terminal.json").read_bytes())
        output = json.loads(terminal["output"])
        require(proof["status"] == "PASS" and proof["contexts"] == 64 and proof["actual_capacity"] == 0
                and terminal["name"] == output["experiment_id"] == experiment
                and terminal["status"] == "SUCCEEDED" and terminal["stateMachineArn"] == WORKFLOW
                and output["configuration_hash"] == row["configuration_sha256"] and output["artifact"] == proof["result"],
                f"S8 result binding differs: {experiment}")
    else:
        require(proof["configuration_hash"] == row["configuration_sha256"], f"Result input differs: {experiment}")
    return terminal_workflow_for_evidence(experiment, proof["status"], proof)


def pending_run():
    scope = json.loads((PACKAGE / "study-scope.json").read_bytes())
    for kind in ("S6", "S7", "S8"):
        for experiment, row in ordered_main_runs(scope, kind):
            home = journal_home(experiment, row)
            if not (home / "close-ack.json").is_file():
                return experiment, row
            receipt = json.loads((home / "close-ack.json").read_bytes())
            require(receipt["experiment"] == experiment and receipt["active"] == "none"
                    and receipt["workflow"] == proof_workflow(experiment, row, home),
                    f"Invalid closed result: {experiment}")
    return None


def reconcile_run(experiment, row, status, capacity):
    home = journal_home(experiment, row)
    start_path = home / "start-intent.json"
    proof_path = home / "verified.json"
    close_pending = (home / "close-intent.json").is_file()
    workflow, active, phase = (status[key] for key in ("workflow", "active", "phase"))
    if workflow == "ABSENT":
        require(active == "none" and phase is None and capacity == 0 and
                not (start_path.exists() or proof_path.exists() or close_pending),
                f"Unresolved intent or occupied capacity: {experiment}")
        return "NEXT_UNSTARTED"

    require(workflow in TERMINAL | {"RUNNING"} and active in ("none", experiment),
            f"Unexpected workflow or owner: {experiment}")
    require(start_path.is_file() and phase == "START_ACK" and 0 <= capacity <= 2,
            f"No exact start acknowledgement: {experiment}")
    start = json.loads(start_path.read_bytes())
    require(start["experiment"] == experiment and start["configuration_hash"] == row["configuration_sha256"],
            f"Start intent belongs to a different input: {experiment}")
    if workflow == "RUNNING":
        require(active == experiment and not close_pending and not proof_path.exists(),
                f"Running workflow conflicts with journal: {experiment}")
        return "ADOPT_RUNNING"

    require(capacity == 0, f"Terminal workflow still holds capacity: {experiment}")
    require(row["kind"] != "S8" or workflow == "SUCCEEDED", f"Failed S8 package requires evidence review: {experiment}")
    require(not close_pending or (active == "none" and proof_path.is_file()),
            f"Unresolved close intent: {experiment}")
    if proof_path.is_file():
        require(proof_workflow(experiment, row, home) == workflow,
                f"Terminal evidence conflicts with AWS: {experiment}")
    return "ADOPT_TERMINAL"


def reconcile():
    pending = pending_run()
    env = study_environment()
    active = _item(CONTROL, "STATE", env).get("active")
    capacity = _item("EXECUTION_GLOBAL", "CAPACITY", env).get("active")
    require(type(capacity) is int, "Invalid worker capacity")
    if pending is None:
        require(active == "none" and capacity == 0, "Study must be idle to resume final export")
        return None, "EXPORT_ONLY"
    experiment, row = pending
    marker = _item(CONTROL, "RUN#" + experiment, env)
    phase = marker.get("phase")
    require(not marker or isinstance(phase, str), f"Invalid start marker: {experiment}")
    arn = WORKFLOW.replace(":stateMachine:", ":execution:") + ":" + experiment
    execution = aws("stepfunctions", "describe-execution", "--execution-arn", arn, env=env)
    if execution:
        require(execution["executionArn"] == marker.get("workflow_arn") == arn
                and execution["stateMachineArn"] == WORKFLOW
                and json.loads(execution["input"]) == {"experiment_id": experiment,
                                                        "configuration_hash": row["configuration_sha256"]},
                f"Live workflow binding differs: {experiment}")
    require(_item(CONTROL, "STATE", env).get("active") == active, "Study owner changed during reconciliation")
    status = {"workflow": execution["status"] if execution else "ABSENT", "active": active, "phase": phase}
    return experiment, reconcile_run(experiment, row, status, capacity)


def runner_error(log):
    with log.open("rb") as handle:
        handle.seek(max(0, log.stat().st_size - 16_384))
        lines = handle.read().decode("utf-8", errors="replace").splitlines()
    # Inspect exception lines only. Previous warnings and successful runs can precede an unrelated failure.
    if lines and lines[-1].startswith("subprocess.CalledProcessError:"):
        # The driver prints one wrapper traceback after the worker's actual exception.
        wrapper = [index for index, line in enumerate(lines) if line == "Traceback (most recent call last):"]
        lines = lines[:wrapper[-1]] if wrapper else []
    return lines[-1] if lines and lines[-1].startswith("RuntimeError:") else ""


def reconcile_after_sso():
    waiting = False
    while True:
        require(not runners(), "Another Chapter 4 runner started during reconciliation")
        try:
            return reconcile()
        except RuntimeError as error:
            if SSO_EXPIRED not in str(error):
                raise
            if not waiting:
                emit("WAITING_FOR_AWS_SSO_LOGIN", profile="adaptive-rho-source")
                waiting = True
            time.sleep(60)


def monitor(repository, resume=False):
    attached = runners()
    require(attached or resume, "No existing Chapter 4 runner to supervise")
    keep_awake = bool(ctypes.windll.kernel32.SetThreadExecutionState(0x80000001))
    emit("SUPERVISOR_ATTACHED" if attached else "SUPERVISOR_RECOVERING",
         runner_pids=attached, idle_sleep_inhibited=keep_awake)
    try:
        while runners():
            time.sleep(15)
        attempt = 1
        while True:
            time.sleep(15 * attempt)
            experiment, decision = reconcile_after_sso()
            require(not runners(), "Another Chapter 4 runner started before handoff")
            log = TECHNICAL / ("ch4-main-supervised-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".log")
            emit("SUPERVISOR_HANDOFF", experiment=experiment, decision=decision, log=log.name, attempt=attempt)
            with log.open("xb") as stream:
                result = subprocess.run([sys.executable, "-u", str(HERE / DRIVER), str(repository)],
                                        stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT, cwd=HERE)
            if result.returncode == 0:
                emit("SUPERVISED_RUNNER_COMPLETED", log=log.name)
                return
            error = runner_error(log)
            if SSO_EXPIRED in error:
                attempt = 1
                continue
            if attempt == 3 or not any(marker in error for marker in TRANSIENT_READ_ERRORS):
                emit("SUPERVISOR_STOPPED", log=log.name, runner_exit=result.returncode)
                raise SystemExit(result.returncode)
            emit("WAITING_FOR_READ_ONLY_RECONCILIATION", log=log.name)
            attempt += 1
    finally:
        if keep_awake:
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument("--resume", action="store_true", help="Reconcile the durable journal if the runner is absent.")
    args = parser.parse_args()
    with exclusive_supervision():
        monitor(args.repository.resolve(strict=True), args.resume)
