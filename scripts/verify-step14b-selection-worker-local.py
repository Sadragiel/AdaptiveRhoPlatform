"""Real portable selection, new workspace, immutable existing fixture inputs."""
import json
import os
import shutil
import subprocess
import sys
import uuid
from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import ROOT, read, verify_snapshot


def main():
    source = ROOT / 'artifacts/step14b/scientific-v2-9ea1efc6749545e39dbbc35fb87837e1'
    workspace = ROOT / 'artifacts/step14b' / ('selection-worker-' + uuid.uuid4().hex)
    dependencies = []
    config_hash = read(source / 'generation.json')['configuration_hash']
    for stage in ('generation', 'evaluation', 'training'):
        snapshot = read(source / f'{stage}.json')
        output = safe_path(source, snapshot['output'])
        verify_snapshot(output, snapshot, dependencies, config_hash)
        shutil.copytree(output, workspace / 'artifacts' / stage)
        dependencies.append({'stage': stage, 'sha256': sha256_file(source / f'{stage}.json')})
    generation = workspace / 'artifacts/generation'
    entry = next(e for e in read(generation / 'manifest.json')['entries'] if read(generation / e['context_path'])['split'] == 'test')
    candidates = [json.loads(line) for line in (generation / entry['candidate_path']).read_text().splitlines()]
    authored = next(c['candidate_id'] for c in candidates if c['family'] == 'structured')
    settings = read(ROOT / 'configs/selection/step09-smoke.json')
    settings.update(experiment_id='v2-portable-selection', candidate_root='artifacts/generation', model_root='artifacts/training',
                    output_root='artifacts/selection', context_indices=[entry['context_index']], allowed_r=[8],
                    hand_authored_candidate_ids=[authored], sample_counts=[64, 128], sample_repeats=2, probe_steps=32, probe_repeats=2)
    config = workspace / 'selection.json'
    atomic_json(config, settings)
    env = {k: v for k, v in os.environ.items() if k in ('PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP')}
    launch = "import os,sys;os.environ.update(OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1');sys.path.insert(0,sys.argv[1]);from pathlib import Path;from adaptive_rho.scientific_selection_worker_v2 import run;run(Path(sys.argv[2]),Path(sys.argv[3]))"
    command = [sys.executable, '-I', '-c', launch, str(ROOT / 'python'), str(workspace), str(config)]
    result = subprocess.run(command, cwd=workspace, env=env, capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError(result.stderr.decode()[-3000:])
    manifest = workspace / 'artifacts/selection/manifest.json'
    original = sha256_file(manifest)
    replay = subprocess.run(command, cwd=workspace, env=env, capture_output=True, timeout=30)
    assert replay.returncode != 0 and b'fresh attempt required' in replay.stderr
    assert sha256_file(manifest) == original
    receipt = read(workspace / 'artifacts/selection/v2-selection-lineage.json')
    assert receipt['validation']['policy_outputs'] == 6
    atomic_json(workspace / 'verification.json', {'receipt': receipt, 'replay_refused': True, 'aws_calls': 0})
    print(json.dumps({'workspace': str(workspace), 'policy_outputs': 6, 'replay_refused': True, 'aws_calls': 0}))


if __name__ == '__main__':
    main()
