"""Fresh, bounded real training process; no network or cloud operations."""
import json
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import ROOT, read, verify_snapshot


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare-only', action='store_true')
    args = parser.parse_args()
    source = ROOT / 'artifacts/step14b/scientific-v2-9ea1efc6749545e39dbbc35fb87837e1'
    workspace = ROOT / 'artifacts/step14b' / ('training-worker-' + uuid.uuid4().hex)
    dependencies = []
    config_hash = read(source / 'generation.json')['configuration_hash']
    for stage in ('generation', 'evaluation'):
        snapshot = read(source / f'{stage}.json')
        output = safe_path(source, snapshot['output'])
        verify_snapshot(output, snapshot, dependencies, config_hash)
        shutil.copytree(output, workspace / 'artifacts' / stage)
        dependencies.append({'stage': stage, 'sha256': sha256_file(source / f'{stage}.json')})
    settings = read(ROOT / 'configs/neural/step08-calibration.json')
    settings.update(experiment_id='v2-portable-training', candidate_root='artifacts/generation',
                    label_root='artifacts/evaluation', output_root='artifacts/training',
                    hidden_size=8, epochs=2, patience=2, top_k=1)
    config = workspace / 'training.json'
    atomic_json(config, settings)
    assert not (workspace / 'AdaptiveRhoPlatform.sln').exists()
    if args.prepare_only:
        print(str(workspace))
        return
    env = {k: v for k, v in os.environ.items() if not k.startswith('AWS_')}
    env.update(PYTHONPATH=str(ROOT / 'python'), OMP_NUM_THREADS='1', MKL_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1', CUDA_VISIBLE_DEVICES='')
    command = [sys.executable, '-m', 'adaptive_rho.scientific_training_worker_v2', '--workspace', str(workspace), '--configuration', str(config)]
    result = subprocess.run(command, cwd=workspace, env=env, capture_output=True, text=True, timeout=90)
    if result.returncode:
        raise RuntimeError(result.stderr[-3000:])
    receipt = json.loads(result.stdout)
    assert receipt['validation']['seeds'] == 3
    model = workspace / 'artifacts/training/accepted-model.onnx'
    assert receipt['model_sha256'] == sha256_file(model)
    replay = subprocess.run(command, cwd=workspace, env=env, capture_output=True, text=True, timeout=30)
    assert replay.returncode != 0 and 'fresh attempt required' in replay.stderr
    assert receipt['model_sha256'] == sha256_file(model)
    atomic_json(workspace / 'verification.json', {'receipt': receipt, 'replay_refused': True, 'aws_calls': 0})
    print(json.dumps({'workspace': str(workspace), 'seeds': 3, 'replay_refused': True, 'aws_calls': 0}))


if __name__ == '__main__':
    main()
