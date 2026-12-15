"""Resumable, local-first orchestration for the complete research pipeline."""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from typing import Callable


SCHEMA_VERSION = "1.0.0"
STAGES = ("generation", "spectral", "model", "selection", "dp", "controller", "reducer")


def canonical_bytes(value: object) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def sha256_bytes(value: bytes) -> str:
    return "sha256:" + hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def atomic_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=path.name + ".tmp-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(canonical_bytes(value))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def safe_path(root: Path, relative: str, *, below: str | None = None) -> Path:
    item = Path(relative)
    if item.is_absolute() or ".." in item.parts:
        raise ValueError(f"unsafe project-relative path: {relative}")
    resolved = (root / item).resolve()
    boundary = ((root / below).resolve() if below else root.resolve())
    if resolved != boundary and boundary not in resolved.parents:
        raise ValueError(f"path escapes {boundary}: {relative}")
    return resolved


def process_is_alive(pid: int) -> bool:
    if pid < 1:
        return False
    if os.name == "nt":
        process_query_limited_information = 0x1000
        still_active = 259
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            return bool(kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code))) and exit_code.value == still_active
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except (ProcessLookupError, PermissionError, OSError):
        return False


def checked_manifest(root: Path, *, require_complete: bool = True) -> tuple[dict, str]:
    path = root / "manifest.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    if require_complete and document.get("complete") is not True:
        raise ValueError(f"incomplete manifest: {path}")
    actual = sha256_file(path)
    companion = root / "manifest.sha256"
    if companion.exists() and companion.read_text(encoding="ascii").split()[0].lower() != actual.lower():
        raise ValueError(f"manifest companion mismatch: {path}")
    return document, actual


class LocalPlatform:
    def __init__(self, config_path: Path, command_runner: Callable[..., subprocess.CompletedProcess] = subprocess.run):
        self.config_path = config_path.resolve()
        self.root = Path(__file__).resolve().parents[2]
        self.config = json.loads(self.config_path.read_text(encoding="utf-8"))
        self._validate_config()
        self.experiment_id = self.config["experiment_id"]
        self.output = safe_path(self.root, self.config["output_root"], below="artifacts")
        self.metadata = self.output / "metadata"
        self.state_path = self.metadata / "state.json"
        self.lock_path = self.metadata / "run.lock"
        self.cancel_path = self.metadata / "cancel.request"
        self.log_path = self.output / "observability" / "events.jsonl"
        self.trace_path = self.output / "observability" / "traces.jsonl"
        self.metrics_path = self.output / "observability" / "metrics.jsonl"
        self.command_runner = command_runner

    def _validate_config(self) -> None:
        expected = {"schema_version", "platform_version", "experiment_id", "root_seed", "output_root",
                    "generation_config", "spectral_config", "selector_config", "model_root",
                    "generation_output", "spectral_output", "selection_output",
                    "selected_policy", "dp", "controller", "limits"}
        if set(self.config) != expected or self.config["schema_version"] != SCHEMA_VERSION:
            raise ValueError("local platform config keys/version mismatch")
        if not self.config["experiment_id"] or self.config["root_seed"] < 0:
            raise ValueError("experiment_id/root_seed invalid")
        for name in ("output_root", "generation_config", "spectral_config", "selector_config", "model_root"):
            safe_path(self.root, self.config[name])
        limits = self.config["limits"]
        if limits["maximum_output_bytes"] < 1 or limits["maximum_runtime_seconds"] < 1:
            raise ValueError("resource limits must be positive")

    def _state(self) -> dict:
        if self.state_path.exists():
            return json.loads(self.state_path.read_text(encoding="utf-8"))
        return {"schema_version": SCHEMA_VERSION, "experiment_id": self.experiment_id,
                "status": "created", "stages": {}, "attempts": 0}

    def _write_state(self, state: dict) -> None:
        state["updated_unix_ms"] = int(time.time() * 1000)
        atomic_json(self.state_path, state)

    def _event(self, level: str, event: str, **fields: object) -> None:
        record = {"timestamp_unix_ms": int(time.time() * 1000), "level": level, "event": event,
                  "experiment_id": self.experiment_id, **fields}
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with self.log_path.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n")

    def _acquire(self) -> None:
        self.metadata.mkdir(parents=True, exist_ok=True)
        try:
            descriptor = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError as error:
            try:
                pid = int(self.lock_path.read_text(encoding="ascii"))
            except (ValueError, OSError):
                pid = -1
            if not process_is_alive(pid):
                self.lock_path.unlink(missing_ok=True)
                descriptor = os.open(self.lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            else:
                raise RuntimeError(f"experiment already running under pid {pid}") from error
        with os.fdopen(descriptor, "w", encoding="ascii") as stream:
            stream.write(str(os.getpid()))

    def _release(self) -> None:
        self.lock_path.unlink(missing_ok=True)

    def _run_command(self, stage: str, command: list[str], env: dict[str, str] | None = None) -> None:
        self._event("info", "command_started", stage=stage, argv=command)
        completed = self.command_runner(command, cwd=self.root, env=env, text=True, capture_output=True)
        self._event("info" if completed.returncode == 0 else "error", "command_finished", stage=stage,
                    exit_code=completed.returncode, stdout=completed.stdout[-4000:], stderr=completed.stderr[-4000:])
        if completed.returncode:
            raise RuntimeError(f"stage {stage} failed with exit code {completed.returncode}: {completed.stderr[-1000:]}")

    def _stage_output(self, stage: str) -> Path:
        mapping = {
            "generation": self.config["generation_output"], "spectral": self.config["spectral_output"],
            "model": self.config["model_root"], "selection": self.config["selection_output"],
            "dp": str(Path(self.config["output_root"]) / "dp"),
            "controller": str(Path(self.config["output_root"]) / "controller")
        }
        return safe_path(self.root, mapping[stage], below="artifacts")

    def _prepare_runtime_configs(self) -> None:
        runtime = self.metadata / "runtime-configs"
        runtime.mkdir(parents=True, exist_ok=True)
        generator = json.loads(safe_path(self.root, self.config["generation_config"]).read_text(encoding="utf-8"))
        generator.update(experiment_id=self.experiment_id, root_seed=self.config["root_seed"],
                         output_root=self.config["generation_output"])
        atomic_json(runtime / "generation.json", generator)
        spectral = json.loads(safe_path(self.root, self.config["spectral_config"]).read_text(encoding="utf-8"))
        spectral.update(experiment_id=self.experiment_id, root_seed=self.config["root_seed"] + 1,
                        input_root=self.config["generation_output"], output_root=self.config["spectral_output"])
        atomic_json(runtime / "spectral.json", spectral)
        selector = json.loads(safe_path(self.root, self.config["selector_config"]).read_text(encoding="utf-8"))
        selector.update(experiment_id=self.experiment_id, root_seed=self.config["root_seed"] + 2,
                        candidate_root=self.config["generation_output"], model_root=self.config["model_root"],
                        output_root=self.config["selection_output"])
        atomic_json(runtime / "selector.json", selector)

    def _execute(self, stage: str) -> None:
        runtime = self.metadata / "runtime-configs"
        python = str(self.root / ".venv" / "Scripts" / "python.exe") if os.name == "nt" else sys.executable
        dotnet = "dotnet"
        cli = str(self.root / "src" / "AdaptiveRho.Cli" / "AdaptiveRho.Cli.csproj")
        environment = dict(os.environ, PYTHONPATH=str(self.root / "python"))
        if stage == "generation":
            self._run_command(stage, [dotnet, "run", "--project", cli, "--configuration", "Release", "--",
                                      "generate-candidates", str(runtime / "generation.json")])
        elif stage == "spectral":
            self._run_command(stage, [python, "-m", "adaptive_rho.spectral.pipeline", str(runtime / "spectral.json")], environment)
        elif stage == "model":
            self._run_command(stage, [python, "-m", "adaptive_rho.neural.validate",
                                      str(safe_path(self.root, self.config["model_root"], below="artifacts"))], environment)
        elif stage == "selection":
            self._run_command(stage, [python, "-m", "adaptive_rho.selection.selector", str(runtime / "selector.json")], environment)
            self._run_command(stage, [python, "-m", "adaptive_rho.selection.validate", str(runtime / "selector.json")], environment)
        elif stage == "dp":
            self._write_dp_config(runtime / "dp.json")
            self._run_command(stage, [dotnet, "run", "--project", cli, "--configuration", "Release", "--",
                                      "run-dp-experiment", str(runtime / "dp.json")])
        elif stage == "controller":
            self._write_controller_config(runtime / "controller.json")
            self._run_command(stage, [dotnet, "run", "--project", cli, "--configuration", "Release", "--",
                                      "simulate-controller", str(runtime / "controller.json")])
        elif stage == "reducer":
            self._reduce()
        else:
            raise ValueError(stage)

    def _write_dp_config(self, path: Path) -> None:
        selection = self._stage_output("selection")
        policy = selection / "context-000000" / "selected-configurations" / self.config["selected_policy"]
        settings = dict(self.config["dp"])
        settings.update(schema_version="1.0.0", runner_version="step10.1", experiment_id=self.experiment_id,
                        context_path=f"{self.config['generation_output']}/contexts/000000.json",
                        selected_policy_path=str(policy.relative_to(self.root)).replace("\\", "/"),
                        expected_policy_sha256=sha256_file(policy),
                        output_root=str((Path(self.config["output_root"]) / "dp")).replace("\\", "/"))
        atomic_json(path, settings)

    def _write_controller_config(self, path: Path) -> None:
        dp_result = json.loads((self._stage_output("dp") / "result.json").read_text(encoding="utf-8"))
        runtime = json.loads((self._stage_output("dp") / "runtime.json").read_text(encoding="utf-8"))
        logical = dp_result["logical_metrics"]
        samples = []
        total_steps, total_dp = logical["steps"], logical["submitted_points"]
        for sequence in range(3):
            steps = total_steps // 3 + (1 if sequence < total_steps % 3 else 0)
            points = total_dp // 3 + (1 if sequence < total_dp % 3 else 0)
            samples.append({"sequence": sequence, "epoch_id": "epoch-0",
                            "configuration_hash": dp_result["configuration_hash"], "steps": steps,
                            "window_seconds": max(runtime["elapsed_seconds"] / 3, 1e-9),
                            "distinguished_points": points, "queue_depth": runtime["peak_queue_depth"],
                            "queue_capacity": runtime["queue_capacity"],
                            "store_latency_milliseconds": runtime["mean_store_latency_milliseconds"],
                            "restarts": logical["lease_retries"],
                            "informative_collisions": logical["informative_collisions"] // 3,
                            "uninformative_collisions": logical["uninformative_collisions"] // 3,
                            "memory_bytes": runtime["managed_memory_bytes"], "failures": logical["injected_failures"],
                            "active_workers": self.config["dp"]["worker_count"], "missing_workers": 0,
                            "estimated_cost_usd": 0, "budget_limit_usd": self.config["controller"]["budget_limit_usd"]})
        config = {"schema_version": SCHEMA_VERSION, "simulation_id": self.experiment_id,
                  "output_root": str(Path(self.config["output_root"]) / "controller").replace("\\", "/"),
                  "initial": {"distinguished_bits": self.config["dp"]["distinguished_bits"],
                              "batch_size": self.config["dp"]["batch_size"],
                              "worker_count": self.config["dp"]["worker_count"],
                              "task_allocation": self.config["dp"]["worker_count"], "restart_limit": 4,
                              "configuration_hash": dp_result["configuration_hash"], "epoch_id": "epoch-0",
                              "experiment_id": self.experiment_id},
                  "bounds": self.config["controller"]["bounds"], "trace": samples}
        atomic_json(path, config)

    def _reduce(self) -> None:
        generation, generation_hash = checked_manifest(self._stage_output("generation"))
        spectral, spectral_hash = checked_manifest(self._stage_output("spectral"))
        model, model_hash = checked_manifest(self._stage_output("model"), require_complete=False)
        selection, selection_hash = checked_manifest(self._stage_output("selection"))
        dp, dp_hash = checked_manifest(self._stage_output("dp"))
        controller, controller_hash = checked_manifest(self._stage_output("controller"))
        policy_path = self._stage_output("selection") / "context-000000" / "selected-configurations" / self.config["selected_policy"]
        policy = json.loads(policy_path.read_text(encoding="utf-8"))
        candidate = policy["candidate"]
        result = json.loads((self._stage_output("dp") / "result.json").read_text(encoding="utf-8"))
        runtime_configs = self.metadata / "runtime-configs"
        row = {"schema_version": SCHEMA_VERSION, "experiment_id": self.experiment_id,
               "context_id": candidate["context_id"], "curve_id": candidate["curve_id"],
               "subgroup_id": candidate["subgroup_id"], "candidate_id": candidate["candidate_id"],
               "configuration_hash": policy["configuration_hash"], "policy": policy["policy"],
               "verified": result["verified"], "discrete_log": result["discrete_log"],
               "source_manifests": {"generation": generation_hash, "spectral": spectral_hash,
                                    "model": model_hash, "selection": selection_hash, "dp": dp_hash,
                                    "controller": controller_hash},
               "model_sha256": model["artifacts"]["accepted-model.onnx"]["sha256"],
               "policy_sha256": sha256_file(policy_path), "code_revision": self._git_revision(),
               "code_sha256": self._code_snapshot_sha256(),
               "platform_config_sha256": sha256_file(self.config_path),
               "runtime_config_sha256": {item.stem: sha256_file(item)
                                         for item in sorted(runtime_configs.glob("*.json"))},
               "container_images": self._image_inventory()}
        bundle = self.output / "bundle"
        atomic_json(bundle / "result-row.json", row)
        dependencies = {"python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
                        "dotnet": self._version(["dotnet", "--version"]),
                        "docker": self._version(["docker", "version", "--format", "{{.Server.Version}}"]),
                        "model_manifest": model_hash, "generation_manifest": generation_hash,
                        "spectral_manifest": spectral_hash, "selection_manifest": selection_hash,
                        "dp_manifest": dp_hash, "controller_manifest": controller_hash,
                        "candidate_rows": generation["candidate_rows"], "label_rows": spectral["label_rows"],
                        "policy_outputs": sum(len(entry["selections"]) for entry in selection["entries"])}
        atomic_json(bundle / "dependencies.json", dependencies)
        files = [bundle / "result-row.json", bundle / "dependencies.json"]
        manifest = {"schema_version": SCHEMA_VERSION, "platform_version": self.config["platform_version"],
                    "experiment_id": self.experiment_id, "complete": True,
                    "files": [{"path": item.name, "sha256": sha256_file(item), "bytes": item.stat().st_size}
                              for item in files], "result_verified": result["verified"],
                    "configuration_hash": policy["configuration_hash"], "code_revision": self._git_revision(),
                    "code_sha256": self._code_snapshot_sha256(),
                    "platform_config_sha256": sha256_file(self.config_path)}
        atomic_json(bundle / "manifest.json", manifest)
        (bundle / "manifest.sha256").write_text(f"{sha256_file(bundle / 'manifest.json')}  manifest.json\n", encoding="ascii")
        object_store = self.output / "object-store" / sha256_file(bundle / "manifest.json")[7:]
        object_store.mkdir(parents=True, exist_ok=True)
        for item in (*files, bundle / "manifest.json", bundle / "manifest.sha256"):
            shutil.copy2(item, object_store / item.name)

    def _image_inventory(self) -> dict:
        path = self.root / "artifacts" / "local" / "images.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"execution_mode": "host", "images": []}

    def _git_revision(self) -> str:
        return self._version(["git", "rev-parse", "HEAD"])

    def _code_snapshot_sha256(self) -> str:
        digest = hashlib.sha256()
        for relative_root in ("src", "python/adaptive_rho", "schemas", "containers"):
            source_root = self.root / relative_root
            for path in sorted(item for item in source_root.rglob("*") if item.is_file()):
                if any(part in {"bin", "obj", "__pycache__"} for part in path.parts):
                    continue
                relative = path.relative_to(self.root).as_posix().encode("utf-8")
                digest.update(relative + b"\0" + path.read_bytes() + b"\0")
        return "sha256:" + digest.hexdigest()

    def _version(self, command: list[str]) -> str:
        completed = subprocess.run(command, cwd=self.root, text=True, capture_output=True)
        return completed.stdout.strip() if completed.returncode == 0 else "unavailable"

    def submit(self, *, resume: bool, inject_failure_before: str | None = None) -> dict:
        self._acquire()
        started = time.monotonic()
        try:
            self._prepare_runtime_configs()
            state = self._state()
            if state["status"] == "complete" and not resume:
                raise RuntimeError("experiment already complete; use inspect or clean its isolated output")
            state["status"], state["attempts"] = "running", state.get("attempts", 0) + 1
            self._write_state(state)
            self.cancel_path.unlink(missing_ok=True)
            injected_marker = self.metadata / f"injected-{inject_failure_before}.marker" if inject_failure_before else None
            for stage in STAGES:
                if self.cancel_path.exists():
                    state["status"] = "cancelled"
                    self._write_state(state)
                    self._event("warning", "experiment_cancelled", stage=stage)
                    return state
                previous = state["stages"].get(stage, {})
                if resume and previous.get("status") == "complete" and self._stage_valid(stage, previous):
                    self._event("info", "stage_resumed", stage=stage, manifest_hash=previous.get("manifest_hash"))
                    continue
                if inject_failure_before == stage and injected_marker is not None and not injected_marker.exists():
                    injected_marker.write_text("injected once\n", encoding="ascii")
                    raise RuntimeError(f"injected process failure before {stage}")
                stage_started = time.monotonic()
                self._event("info", "stage_started", stage=stage, trace_id=f"{self.experiment_id}:{stage}")
                self._execute(stage)
                manifest_path = self.output / "bundle" if stage == "reducer" else self._stage_output(stage)
                _, manifest_hash = checked_manifest(manifest_path, require_complete=stage != "model")
                state["stages"][stage] = {"status": "complete", "manifest_hash": manifest_hash,
                                          "duration_seconds": round(time.monotonic() - stage_started, 6)}
                self._write_state(state)
                self._append_observation(stage, state["stages"][stage])
                elapsed = time.monotonic() - started
                output_bytes = sum(item.stat().st_size for item in self.output.rglob("*") if item.is_file())
                if output_bytes > self.config["limits"]["maximum_output_bytes"]:
                    raise RuntimeError(f"output limit exceeded: {output_bytes} bytes")
                if elapsed > self.config["limits"]["maximum_runtime_seconds"]:
                    raise RuntimeError(f"runtime limit exceeded: {elapsed:.3f} seconds")
            state["status"] = "complete"
            state.pop("last_error", None)
            state.pop("cancellation_requested", None)
            state["duration_seconds"] = round(time.monotonic() - started, 6)
            state["bundle_manifest_hash"] = sha256_file(self.output / "bundle" / "manifest.json")
            self._write_state(state)
            self._event("info", "experiment_completed", bundle_manifest_hash=state["bundle_manifest_hash"])
            return state
        except BaseException as error:
            state = self._state()
            state["status"], state["last_error"] = "failed", str(error)
            self._write_state(state)
            self._event("error", "experiment_failed", error=str(error))
            raise
        finally:
            self._release()

    def _stage_valid(self, stage: str, state: dict) -> bool:
        root = self.output / "bundle" if stage == "reducer" else self._stage_output(stage)
        try:
            _, actual = checked_manifest(root, require_complete=stage != "model")
            if actual != state.get("manifest_hash"):
                return False
            if stage == "reducer":
                row = json.loads((root / "result-row.json").read_text(encoding="utf-8"))
                return (row.get("container_images") == self._image_inventory()
                        and row.get("code_sha256") == self._code_snapshot_sha256()
                        and row.get("platform_config_sha256") == sha256_file(self.config_path))
            return True
        except (OSError, ValueError, KeyError, json.JSONDecodeError):
            return False

    def _append_observation(self, stage: str, stage_state: dict) -> None:
        self.trace_path.parent.mkdir(parents=True, exist_ok=True)
        trace = {"experiment_id": self.experiment_id, "trace_id": f"{self.experiment_id}:{stage}",
                 "stage": stage, "status": "complete", "manifest_hash": stage_state["manifest_hash"]}
        metric = {"experiment_id": self.experiment_id, "stage": stage,
                  "duration_seconds": stage_state["duration_seconds"], "status": 1}
        for path, value in ((self.trace_path, trace), (self.metrics_path, metric)):
            with path.open("a", encoding="utf-8", newline="\n") as stream:
                stream.write(json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n")

    def status(self) -> dict:
        return self._state()

    def cancel(self) -> dict:
        self.metadata.mkdir(parents=True, exist_ok=True)
        self.cancel_path.write_text("cancel requested\n", encoding="ascii")
        state = self._state()
        state["cancellation_requested"] = True
        self._write_state(state)
        return state

    def inspect(self) -> dict:
        state = self._state()
        bundle = self.output / "bundle" / "manifest.json"
        return {"state": state, "bundle": json.loads(bundle.read_text(encoding="utf-8")) if bundle.exists() else None,
                "output_bytes": sum(path.stat().st_size for path in self.output.rglob("*") if path.is_file()) if self.output.exists() else 0}


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("submit", "resume", "status", "cancel", "inspect"):
        item = sub.add_parser(name)
        item.add_argument("config", type=Path)
        if name in ("submit", "resume"):
            item.add_argument("--inject-failure-before", choices=STAGES)
    args = parser.parse_args()
    platform = LocalPlatform(args.config)
    if args.command in ("submit", "resume"):
        result = platform.submit(resume=args.command == "resume", inject_failure_before=args.inject_failure_before)
    else:
        result = getattr(platform, args.command)()
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
