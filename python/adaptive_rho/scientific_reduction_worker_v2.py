"""Bounded smoke reduction; no statistical speedup or AWS billing claims.

Cloud provenance must be established by the trusted coordinator, not by this
worker or the aws_executed flag. Settings are immutable host-bound input.
"""
import json
import os
import re
from pathlib import Path
from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.scientific_local_v2 import inventory
from adaptive_rho.scientific_semantic_validator_v2 import verify_execution_equation


def build_report(settings, context, result, model_hash):
    kinds = {'local-two-process-smoke': False, 'cloud-two-process-smoke': True}
    kind = settings.get('kind')
    if kind not in kinds or result.get('aws_executed') is not kinds[kind]:
        raise ValueError('execution environment differs from bound reduction settings')
    if not isinstance(model_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', model_hash):
        raise ValueError('invalid model hash')
    verification = verify_execution_equation(context, result, settings['experiment_id'], settings['configuration_hash'])
    return {'schema_version': '2.0.0', 'kind': kind, 'experiment_id': settings['experiment_id'],
            'configuration_hash': settings['configuration_hash'], 'solver_result': result,
            'model_sha256': model_hash, 'discrete_log': verification['discrete_log'],
            'solver_equation_verified': True, 'aws_executed': kinds[kind], 'billing_usd': None,
            'note': 'Integration smoke only; no speedup, scale or dissertation evidence claim.'}


def run(workspace: Path, configuration: Path) -> dict:
    workspace = workspace.resolve(strict=True)
    config_hash = sha256_file(configuration)
    settings = json.loads(configuration.read_text())
    if (set(settings) != {'schema_version', 'experiment_id', 'configuration_hash', 'kind'}
            or settings['schema_version'] != '2.0.0' or settings['kind'] not in ('local-two-process-smoke', 'cloud-two-process-smoke')
            or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', settings['experiment_id'])
            or not re.fullmatch(r'sha256:[a-f0-9]{64}', settings['configuration_hash'])):
        raise ValueError('invalid reduction smoke settings')
    artifacts = workspace / 'artifacts'
    sources = [artifacts / s for s in ('generation', 'evaluation', 'training', 'selection', 'execution')]
    if artifacts.is_symlink() or any(p.is_symlink() or not p.is_dir() for p in sources):
        raise ValueError('invalid reduction sources')
    before = [inventory(p) for p in sources]
    if sum(f['bytes'] for rows in before for f in rows) > 100000000:
        raise ValueError('reduction input budget exceeded')
    read = lambda path: json.loads(path.read_text())
    held = read(sources[3] / 'v2-held-out.json')
    context_path = safe_path(sources[0], held['context_path'])
    if sha256_file(context_path) != held['context_sha256']:
        raise ValueError('reduction context hash mismatch')
    context = read(context_path)
    result = read(sources[4] / 'result.json')
    report = build_report(settings, context, result, sha256_file(sources[2] / 'accepted-model.onnx'))
    output = artifacts / 'reduction'
    if output.exists() or output.is_symlink():
        raise ValueError('reduction output exists; fresh attempt required')
    fd = os.open(workspace / 'reduction-started', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    if [inventory(p) for p in sources] != before or sha256_file(configuration) != config_hash:
        raise ValueError('reduction inputs changed')
    atomic_json(output / 'result.json', report)
    receipt = {'schema_version': '2.0.0', 'stage': 'reduction', 'experiment_id': settings['experiment_id'],
               'settings_sha256': config_hash, 'result_sha256': sha256_file(output / 'result.json'),
               'solver_equation_verified': True}
    atomic_json(output / 'v2-reduction-lineage.json', receipt)
    return receipt
