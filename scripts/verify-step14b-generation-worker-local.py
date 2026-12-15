"""Actual C# generation in a fresh workspace, independently checked in Python."""
import json
import os
import shutil
import subprocess
import uuid
from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import ROOT, read
from adaptive_rho.selection.selector import checked_manifest, hard_validate


def main():
    workspace = ROOT / 'artifacts/step14b' / ('generation-worker-' + uuid.uuid4().hex)
    workspace.mkdir()
    settings = read(ROOT / 'configs/generation/step06-smoke.json')
    settings.update(experiment_id='v2-portable-generation', output_root='artifacts/generation', r_values=[8], pool_size_per_context_per_r=4)
    config = workspace / 'settings.json'
    atomic_json(config, settings)
    dotnet = shutil.which('dotnet')
    if not dotnet:
        raise RuntimeError('dotnet absent')
    dll = ROOT / 'src/AdaptiveRho.Cli/bin/Release/net8.0/AdaptiveRho.Cli.dll'
    command = [dotnet, str(dll), 'generate-worker', str(config), '--workspace', str(workspace)]
    env = {k: v for k, v in os.environ.items() if k in ('PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'DOTNET_ROOT')}
    env.update(DOTNET_CLI_TELEMETRY_OPTOUT='1', DOTNET_NOLOGO='1', HOME=str(workspace))
    settings['context_count'] = 100
    atomic_json(config, settings)
    invalid = subprocess.run(command, cwd=workspace, env=env, capture_output=True, timeout=10)
    assert invalid.returncode != 0 and not (workspace / 'generation-started').exists()
    settings['context_count'] = 10
    atomic_json(config, settings)
    result = subprocess.run(command, cwd=workspace, env=env, capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError(result.stderr.decode()[-2000:])
    output = workspace / 'artifacts/generation'
    manifest, digest = checked_manifest(output)
    count = 0
    for entry in manifest['entries']:
        context_path = safe_path(output, entry['context_path'])
        candidate_path = safe_path(output, entry['candidate_path'])
        assert sha256_file(context_path) == entry['context_sha256']
        assert sha256_file(candidate_path) == entry['candidate_sha256']
        context = read(context_path)
        for line in candidate_path.read_text().splitlines():
            hard_validate(context, json.loads(line), (8,))
            count += 1
    assert count == 40 and manifest['completed_contexts'] == 10
    replay = subprocess.run(command, cwd=workspace, env=env, capture_output=True, timeout=10)
    assert replay.returncode != 0 and b'fresh attempt required' in replay.stderr
    assert sha256_file(output / 'manifest.json') == digest
    receipt = {'mathematically_validated_candidates': count, 'contexts': 10, 'manifest_sha256': digest,
               'generator_dll_sha256': sha256_file(dll), 'replay_refused': True, 'expanded_bounds_refused': True, 'aws_calls': 0}
    atomic_json(workspace / 'verification.json', receipt)
    print(json.dumps({'workspace': str(workspace), **receipt}))


if __name__ == '__main__':
    main()
