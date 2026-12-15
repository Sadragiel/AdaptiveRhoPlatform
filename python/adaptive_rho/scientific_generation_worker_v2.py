"""Independent output validator for the host's bounded C# generator process."""
import json
from pathlib import Path
from adaptive_rho.local_platform import atomic_json, safe_path, sha256_file
from adaptive_rho.selection.selector import checked_manifest, hard_validate


def run(workspace: Path, configuration: Path) -> dict:
    workspace = workspace.resolve(strict=True)
    output = workspace / 'artifacts/generation'
    if output.is_symlink() or (workspace / 'artifacts').is_symlink():
        raise ValueError('invalid generation directory')
    settings = json.loads(configuration.read_text())
    manifest, digest = checked_manifest(output)
    if manifest['experiment_id'] != settings['experiment_id'] or len(manifest['entries']) != 10:
        raise ValueError('generation identity/count mismatch')
    count = 0
    for entry in manifest['entries']:
        context_path, candidate_path = (safe_path(output, entry[n]) for n in ('context_path', 'candidate_path'))
        if context_path.is_symlink() or candidate_path.is_symlink():
            raise ValueError('symlink in generation')
        if sha256_file(context_path) != entry['context_sha256'] or sha256_file(candidate_path) != entry['candidate_sha256']:
            raise ValueError('generation shard hash mismatch')
        context = json.loads(context_path.read_text())
        candidates = [json.loads(line) for line in candidate_path.read_text().splitlines()]
        if len(candidates) != 4 or not 9 <= int(context['modulus']).bit_length() <= 11:
            raise ValueError('generation size mismatch')
        for candidate in candidates:
            hard_validate(context, candidate, (8,))
            count += 1
    if count != 40 or manifest['candidate_rows'] != count:
        raise ValueError('generation row mismatch')
    receipt = {'schema_version': '2.0.0', 'stage': 'generation', 'experiment_id': settings['experiment_id'],
               'settings_sha256': sha256_file(configuration), 'manifest_sha256': digest, 'candidate_rows': count}
    atomic_json(output / 'v2-generation-lineage.json', receipt)
    return receipt
