from __future__ import annotations

import json
import multiprocessing
from pathlib import Path
import shutil
import time
import uuid

import pytest

from adaptive_rho.local_platform import LocalPlatform, atomic_json, checked_manifest, safe_path, sha256_file


def project_root() -> Path:
    return Path(__file__).resolve().parents[2]


class FakePlatform(LocalPlatform):
    def __init__(self, config_path: Path, suffix: str):
        super().__init__(config_path)
        self.output = project_root() / "artifacts" / "local" / f"test-{suffix}"
        self.metadata = self.output / "metadata"
        self.state_path = self.metadata / "state.json"
        self.lock_path = self.metadata / "run.lock"
        self.cancel_path = self.metadata / "cancel.request"
        self.log_path = self.output / "observability" / "events.jsonl"
        self.trace_path = self.output / "observability" / "traces.jsonl"
        self.metrics_path = self.output / "observability" / "metrics.jsonl"

    def _prepare_runtime_configs(self) -> None:
        (self.metadata / "runtime-configs").mkdir(parents=True, exist_ok=True)

    def _stage_output(self, stage: str) -> Path:
        return self.output / "fake-stages" / stage

    def _execute(self, stage: str) -> None:
        root = self.output / "bundle" if stage == "reducer" else self._stage_output(stage)
        root.mkdir(parents=True, exist_ok=True)
        atomic_json(root / "manifest.json", {"schema_version": "1.0.0", "complete": True, "stage": stage})


class SlowFakePlatform(FakePlatform):
    def _execute(self, stage: str) -> None:
        if stage == "dp":
            (self.metadata / "dp-started.marker").write_text("started\n", encoding="ascii")
            time.sleep(30)
        super()._execute(stage)


def run_until_terminated(config_path: str, suffix: str) -> None:
    SlowFakePlatform(Path(config_path), suffix).submit(resume=False)


def smoke_config() -> Path:
    return project_root() / "configs" / "local" / "step12-smoke.json"


def test_config_is_strict_and_paths_cannot_escape() -> None:
    platform = LocalPlatform(smoke_config())
    assert platform.experiment_id == "step12-smoke"
    assert platform._code_snapshot_sha256().startswith("sha256:")
    assert platform._code_snapshot_sha256() == platform._code_snapshot_sha256()
    with pytest.raises(ValueError, match="unsafe|escapes"):
        safe_path(project_root(), "../historical")


def test_atomic_manifest_hash_validation_detects_tamper(tmp_path: Path) -> None:
    atomic_json(tmp_path / "manifest.json", {"complete": True, "value": 1})
    (tmp_path / "manifest.sha256").write_text(f"{sha256_file(tmp_path / 'manifest.json')}  manifest.json\n")
    assert checked_manifest(tmp_path)[0]["value"] == 1
    atomic_json(tmp_path / "manifest.json", {"complete": True, "value": 2})
    with pytest.raises(ValueError, match="mismatch"):
        checked_manifest(tmp_path)


def test_injected_process_failure_resumes_completed_stages() -> None:
    suffix = uuid.uuid4().hex
    platform = FakePlatform(smoke_config(), suffix)
    try:
        with pytest.raises(RuntimeError, match="injected process failure before dp"):
            platform.submit(resume=False, inject_failure_before="dp")
        failed = platform.status()
        assert failed["status"] == "failed"
        assert set(failed["stages"]) == {"generation", "spectral", "model", "selection"}
        hashes = {name: value["manifest_hash"] for name, value in failed["stages"].items()}

        completed = platform.submit(resume=True)
        assert completed["status"] == "complete"
        assert set(completed["stages"]) == {"generation", "spectral", "model", "selection", "dp", "controller", "reducer"}
        assert hashes == {name: completed["stages"][name]["manifest_hash"] for name in hashes}
        assert not platform.lock_path.exists()
    finally:
        shutil.rmtree(platform.output, ignore_errors=True)


def test_cancel_and_inspect_are_persistent() -> None:
    suffix = uuid.uuid4().hex
    platform = FakePlatform(smoke_config(), suffix)
    try:
        state = platform.cancel()
        assert state["cancellation_requested"] is True
        assert platform.cancel_path.exists()
        inspected = platform.inspect()
        assert inspected["state"]["experiment_id"] == "step12-smoke"
        assert inspected["bundle"] is None
    finally:
        shutil.rmtree(platform.output, ignore_errors=True)


def test_stale_lock_is_recovered_for_process_restart() -> None:
    suffix = uuid.uuid4().hex
    platform = FakePlatform(smoke_config(), suffix)
    try:
        platform.metadata.mkdir(parents=True)
        platform.lock_path.write_text("99999999", encoding="ascii")
        platform._acquire()
        assert platform.lock_path.read_text(encoding="ascii") == str(__import__("os").getpid())
        platform._release()
    finally:
        shutil.rmtree(platform.output, ignore_errors=True)


def test_forced_process_termination_preserves_resumability() -> None:
    suffix = uuid.uuid4().hex
    platform = FakePlatform(smoke_config(), suffix)
    process = multiprocessing.Process(target=run_until_terminated, args=(str(smoke_config()), suffix))
    try:
        process.start()
        marker = platform.metadata / "dp-started.marker"
        deadline = time.monotonic() + 10
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert marker.exists(), "child did not reach the DP stage"
        process.terminate()
        process.join(timeout=5)
        assert not process.is_alive()
        assert platform.lock_path.exists()

        completed = platform.submit(resume=True)
        assert completed["status"] == "complete"
        assert set(completed["stages"]) == set(("generation", "spectral", "model", "selection", "dp", "controller", "reducer"))
        assert not platform.lock_path.exists()
    finally:
        if process.is_alive():
            process.terminate()
            process.join(timeout=5)
        shutil.rmtree(platform.output, ignore_errors=True)
