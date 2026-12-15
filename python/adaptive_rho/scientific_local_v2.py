"""Bounded six-stage local integration harness; not an AWS worker entry point.

Uses real existing scientific commands in fresh attempt directories. Completed
stages are immutable snapshots; resume verifies every byte before reuse.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

from adaptive_rho.local_platform import atomic_json, canonical_bytes, sha256_bytes, sha256_file, safe_path

STAGES = ('generation', 'evaluation', 'training', 'selection', 'execution', 'reduction')
ROOT = Path(__file__).resolve().parents[2]


def read(path: Path):
    return json.loads(path.read_text(encoding='utf-8'))


def inventory(root: Path) -> list[dict]:
    files = []
    for path in sorted(root.rglob('*')):
        if path.is_symlink():
            raise ValueError('symlink in stage output')
        if path.is_file():
            files.append({'path': path.relative_to(root).as_posix(), 'sha256': sha256_file(path), 'bytes': path.stat().st_size})
    if not files:
        raise ValueError('empty stage output')
    return files


def verify_snapshot(root: Path, snapshot: dict, dependencies: list[dict], config_hash: str) -> None:
    if snapshot['configuration_hash'] != config_hash or snapshot['dependencies'] != dependencies:
        raise ValueError('snapshot lineage/config mismatch')
    if inventory(root) != snapshot['files']:
        raise ValueError('stage output changed after completion')


def validate_training_inputs(candidates: Path, labels: Path) -> dict:
    """Verify shard bytes and join uniqueness BEFORE existing trainer loads data."""
    from adaptive_rho.neural.train import checked_manifest, build_dataset
    cm, ch = checked_manifest(candidates)
    lm, _ = checked_manifest(labels)
    if lm['input_manifest_hash'] != ch:
        raise ValueError('label lineage mismatch')
    seen_contexts, seen_candidates, seen_labels = set(), set(), set()
    for entry in cm['entries']:
        for key in ('context', 'candidate'):
            path = safe_path(candidates, entry[f'{key}_path'])
            if sha256_file(path) != entry[f'{key}_sha256']:
                raise ValueError('candidate shard hash mismatch')
        context = read(safe_path(candidates, entry['context_path']))
        if context['context_id'] in seen_contexts:
            raise ValueError('duplicate context')
        seen_contexts.add(context['context_id'])
        for line in safe_path(candidates, entry['candidate_path']).read_text().splitlines():
            row = json.loads(line)
            if row['candidate_id'] in seen_candidates or row['context_id'] != context['context_id']:
                raise ValueError('duplicate/cross-context candidate')
            seen_candidates.add(row['candidate_id'])
    for entry in lm['entries']:
        path = safe_path(labels, entry['label_path'])
        if sha256_file(path) != entry['label_sha256']:
            raise ValueError('label shard hash mismatch')
        for line in path.read_text().splitlines():
            row = json.loads(line)
            if row['candidate_id'] in seen_labels:
                raise ValueError('duplicate label')
            seen_labels.add(row['candidate_id'])
    if seen_candidates != seen_labels:
        raise ValueError('candidate/label coverage mismatch')
    _, metadata = build_dataset(candidates, labels)
    if any(metadata['split_rows'][split] < 2 for split in ('train', 'validation', 'test')):
        raise ValueError('insufficient grouped split rows')
    return metadata


class ScientificLocalV2:
    def __init__(self, run_id: str):
        import re
        if not re.fullmatch(r'[a-f0-9]{32}', run_id):
            raise ValueError('run ID must be a fresh UUID hex')
        self.run_id = run_id
        self.output = ROOT / 'artifacts' / 'step14b' / f'scientific-v2-{run_id}'
        self.output.mkdir(parents=True, exist_ok=True)
        # Include templates and scientific source bytes: stale code cannot resume silently.
        paths = [p for base in ('python/adaptive_rho', 'src') for p in (ROOT / base).rglob('*')
                 if p.is_file() and not any(part in ('bin', 'obj', '__pycache__') for part in p.parts)]
        paths += [ROOT / 'configs' / folder / name for folder, name in (
            ('generation', 'step06-smoke.json'), ('spectral', 'step07-smoke.json'),
            ('neural', 'step08-calibration.json'), ('selection', 'step09-smoke.json'), ('local', 'step12-smoke.json'))]
        self.config_hash = sha256_bytes(canonical_bytes([(p.relative_to(ROOT).as_posix(), sha256_file(p)) for p in sorted(paths)]))
        self.paths: dict[str, Path] = {}
        self.dependencies: list[dict] = []
        self.deadline = 0.0

    def command(self, args: list[str]) -> None:
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('local graph deadline')
        env = {k: v for k, v in os.environ.items() if not k.startswith('AWS_')}
        env.update(PYTHONPATH=str(ROOT / 'python'), OMP_NUM_THREADS='1', MKL_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1')
        # Fixed command list, no shell; no AWS credentials needed by scientific processes.
        result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True, timeout=min(remaining, 300))
        if result.returncode:
            raise RuntimeError(f'scientific command failed ({result.returncode}): {result.stderr[-2000:]}')

    def python(self, module: str, config: Path) -> None:
        self.command([sys.executable, '-m', module, str(config)])

    def dotnet(self, command: str, config: Path) -> None:
        dll = ROOT / 'src/AdaptiveRho.Cli/bin/Release/net8.0/AdaptiveRho.Cli.dll'
        self.command(['dotnet', str(dll), command, str(config)])

    def relative(self, path: Path) -> str:
        return path.relative_to(ROOT).as_posix()

    def execute(self, stage: str, output: Path) -> None:
        config = output.parent / 'config.json'
        experiment = f'v2-{self.run_id}'
        if stage == 'generation':
            settings = read(ROOT / 'configs/generation/step06-smoke.json')
            settings.update(experiment_id=experiment, output_root=self.relative(output), r_values=[8], pool_size_per_context_per_r=4)
            atomic_json(config, settings)
            self.dotnet('generate-candidates', config)
        elif stage == 'evaluation':
            settings = read(ROOT / 'configs/spectral/step07-smoke.json')
            settings.update(experiment_id=experiment, input_root=self.relative(self.paths['generation']),
                            output_root=self.relative(output), sample_counts=[64, 128], repeats=2)
            atomic_json(config, settings)
            self.python('adaptive_rho.spectral.pipeline', config)
        elif stage == 'training':
            metadata = validate_training_inputs(self.paths['generation'], self.paths['evaluation'])
            settings = read(ROOT / 'configs/neural/step08-calibration.json')
            settings.update(experiment_id=experiment, candidate_root=self.relative(self.paths['generation']),
                            label_root=self.relative(self.paths['evaluation']), output_root=self.relative(output),
                            hidden_size=8, epochs=2, patience=2, top_k=1)
            atomic_json(config, settings)
            self.python('adaptive_rho.neural.train', config)
            self.python('adaptive_rho.neural.validate', output)
            atomic_json(output / 'v2-training-lineage.json', {
                'schema_version': '2.0.0', 'dataset': metadata,
                'normalization': 'training split only; buffers embedded in accepted-model.onnx',
                'settings_sha256': sha256_file(config), 'model_sha256': sha256_file(output / 'accepted-model.onnx')})
        elif stage == 'selection':
            source = self.paths['generation']
            entries = read(source / 'manifest.json')['entries']
            held_out = [e for e in entries if read(source / e['context_path'])['split'] == 'test']
            if not held_out:
                raise ValueError('missing held-out solver context')
            entry = held_out[0]  # Fixed source ordering, not chosen by observed performance.
            candidates = [json.loads(s) for s in (source / entry['candidate_path']).read_text().splitlines()]
            authored = next(c['candidate_id'] for c in candidates if c['family'] == 'structured')
            settings = read(ROOT / 'configs/selection/step09-smoke.json')
            settings.update(experiment_id=experiment, candidate_root=self.relative(source), model_root=self.relative(self.paths['training']),
                            output_root=self.relative(output), context_indices=[entry['context_index']], allowed_r=[8],
                            hand_authored_candidate_ids=[authored], sample_counts=[64, 128], sample_repeats=2,
                            probe_steps=32, probe_repeats=2)
            atomic_json(config, settings)
            self.python('adaptive_rho.selection.selector', config)
            self.python('adaptive_rho.selection.validate', config)
            atomic_json(output / 'v2-held-out.json', entry)
        elif stage == 'execution':
            entry = read(self.paths['selection'] / 'v2-held-out.json')
            index = entry['context_index']
            policy = self.paths['selection'] / f'context-{index:06d}/selected-configurations/multi_criteria.json'
            settings = read(ROOT / 'configs/local/step12-smoke.json')['dp']
            settings.update(schema_version='1.0.0', runner_version='step10.1', experiment_id=experiment,
                            context_path=self.relative(self.paths['generation'] / entry['context_path']),
                            selected_policy_path=self.relative(policy), expected_policy_sha256=sha256_file(policy),
                            output_root=self.relative(output), worker_count=2, walk_count=64)
            atomic_json(config, settings)
            self.dotnet('run-dp-experiment', config)
            if read(output / 'result.json')['verified'] is not True:
                raise ValueError('bounded solver did not produce a verified result')
        elif stage == 'reduction':
            output.mkdir()
            atomic_json(output / 'result.json', {
                'schema_version': '2.0.0', 'kind': 'local-integration-smoke-not-dissertation-evidence',
                'experiment_id': experiment, 'dependencies': self.dependencies,
                'solver_result': read(self.paths['execution'] / 'result.json'),
                'model_sha256': sha256_file(self.paths['training'] / 'accepted-model.onnx'),
                'billing_usd': None, 'aws_executed': False})
        else:
            raise ValueError('unknown stage')

    def run(self, stop_after: str | None = None) -> dict:
        lock = self.output / 'exclusive.lock'
        # Deliberately no stale-lock takeover: hard-kill ownership is uncertain.
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.close(descriptor)
        self.deadline = time.monotonic() + 1200
        self.paths, self.dependencies = {}, []
        try:
            for stage in STAGES:
                checkpoint = self.output / f'{stage}.json'
                if checkpoint.exists():
                    snapshot = read(checkpoint)
                    output = safe_path(self.output, snapshot['output'])
                    verify_snapshot(output, snapshot, self.dependencies, self.config_hash)
                    resumed = True
                else:
                    attempt = self.output / 'attempts' / stage / uuid.uuid4().hex
                    attempt.mkdir(parents=True)
                    output = attempt / 'output'
                    started = time.monotonic()
                    self.execute(stage, output)
                    snapshot = {'schema_version': '2.0.0', 'stage': stage, 'configuration_hash': self.config_hash,
                                'dependencies': list(self.dependencies), 'output': output.relative_to(self.output).as_posix(),
                                'files': inventory(output), 'wall_seconds': time.monotonic() - started}
                    if sum(p.stat().st_size for p in self.output.rglob('*') if p.is_file()) > 100_000_000:
                        raise RuntimeError('local smoke output exceeds 100MB')
                    if time.monotonic() > self.deadline:
                        raise TimeoutError('local graph deadline')
                    atomic_json(checkpoint, snapshot)
                    resumed = False
                self.paths[stage] = output
                self.dependencies.append({'stage': stage, 'sha256': sha256_file(checkpoint)})
                print(json.dumps({'stage': stage, 'resumed': resumed, 'snapshot': self.dependencies[-1]}), flush=True)
                if stage == stop_after:
                    break
            return {'stages': len(self.dependencies), 'complete': len(self.dependencies) == len(STAGES),
                    'output': str(self.output), 'aws_executed': False}
        finally:
            lock.unlink()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--stop-after', choices=STAGES)
    args = parser.parse_args()
    print(json.dumps(ScientificLocalV2(args.run_id).run(args.stop_after)))


if __name__ == '__main__':
    main()
