"""Independent bounded generation semantics, over already authenticated files.

No generator/evaluator imports, AWS, filesystem, random draws or output writes.
The enclosing stage manifest still needs immutable ancestry/identity validation.
"""
from collections import Counter
import re
from adaptive_rho.scientific_semantic_validator_v2 import _integer, _prime, _add, _multiply
from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def verify_generation(manifest, files, *, campaign, settings_hash, check_deadline):
    if (not isinstance(campaign, str) or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', campaign)
            or not isinstance(settings_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', settings_hash)
            or not callable(check_deadline) or not isinstance(manifest, dict)
            or manifest.get('schema_version') != '1.0.0' or manifest.get('experiment_id') != campaign
            or manifest.get('configuration_hash') != settings_hash or manifest.get('complete') is not True):
        raise ValueError('generation identity mismatch')
    for name, count in [('expected_contexts', 10), ('completed_contexts', 10), ('candidate_rows', 40)]:
        if type(manifest.get(name)) is not int or manifest[name] != count:
            raise ValueError('generation count mismatch')
    entries = manifest.get('entries')
    if not isinstance(entries, list) or len(entries) != 10 or not isinstance(files, dict):
        raise ValueError('requires fixed ten-context smoke')
    # Bound all supplied data before JSON decoding or mathematics.
    if len(files) > 64 or any(type(v) is not bytes or len(v) > 1_000_000 for v in files.values()):
        raise ValueError('generation file budget exceeded')
    if sum(map(len, files.values())) > 4_000_000:
        raise ValueError('generation total byte budget exceeded')
    identities = {name: set() for name in ('context_id', 'curve_id', 'subgroup_id', 'candidate_id')}
    groups = {}
    splits, families = Counter(), Counter()
    def shard(path, expected):
        data = files.get(path)
        if data is None or _sha(data) != expected:
            raise ValueError('generation shard integrity mismatch')
        return data
    for index, entry in enumerate(entries):
        check_deadline()
        if (not isinstance(entry, dict) or type(entry.get('context_index')) is not int
                or entry['context_index'] != index or type(entry.get('candidate_count')) is not int
                or entry['candidate_count'] != 4 or entry.get('context_path') != f'contexts/{index:06d}.json'
                or entry.get('candidate_path') != f'candidates/{index:06d}.jsonl'):
            raise ValueError('generation entry mismatch')
        context = _json(shard(entry['context_path'], entry.get('context_sha256')))
        lines = shard(entry['candidate_path'], entry.get('candidate_sha256')).splitlines()
        if not isinstance(context, dict) or len(lines) != 4:
            raise ValueError('generation context/candidate shape mismatch')
        if context.get('schema_version') != '1.0.0' or context.get('experimental_regime') != 'correctness':
            raise ValueError('unsupported context regime')
        split = context.get('split')
        if split not in ('train', 'validation', 'test'):
            raise ValueError('invalid split')
        for name in ('context_id', 'curve_id', 'subgroup_id'):
            value = context.get(name)
            if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,255}', value) or value in identities[name]:
                raise ValueError('duplicate/invalid context identity')
            identities[name].add(value)
        p, q = _integer(context.get('modulus'), 2047), _integer(context.get('subgroup_order'), 4096)
        if p < 256 or not _prime(p) or not _prime(q):
            raise ValueError('requires bounded prime field/subgroup')
        if type(context.get('field_bits')) is not int or context['field_bits'] != p.bit_length():
            raise ValueError('field bits mismatch')
        a, b = _integer(context.get('a'), p - 1), _integer(context.get('b'), p - 1)
        if (4 * a ** 3 + 27 * b ** 2) % p == 0:
            raise ValueError('singular curve')
        def point(value):
            if not isinstance(value, dict) or set(value) != {'x', 'y'}:
                raise ValueError('invalid finite point')
            x, y = _integer(value['x'], p - 1), _integer(value['y'], p - 1)
            if (y*y - x*x*x - a*x - b) % p:
                raise ValueError('off-curve point')
            return x, y
        generator, target = point(context.get('generator')), point(context.get('target'))
        if _multiply(generator, q, p, a) is not None or _multiply(target, q, p, a) is not None:
            raise ValueError('incorrect subgroup')
        # Exhaustive curve cardinality is cheap ONLY under the fixed p<=2047 cap.
        order = 1
        for x in range(p):
            if x % 64 == 0:
                check_deadline()
            rhs = (x*x*x + a*x + b) % p
            order += 1 if rhs == 0 else (2 if pow(rhs, (p-1)//2, p) == 1 else 0)
        if (_integer(context.get('full_curve_order'), 4096) != order
                or _integer(context.get('cofactor'), 4096) * q != order):
            raise ValueError('curve cardinality/cofactor mismatch')
        if _multiply(generator, _integer(context.get('validation_scalar'), q-1), p, a) != target:
            raise ValueError('known-answer mismatch')
        # Prevent relabelling the same mathematical group across data splits.
        group = (p, a, b, q)
        if group in groups and groups[group] != split:
            raise ValueError('mathematical group split leakage')
        groups[group] = split
        splits[split] += 1
        for line in lines:
            check_deadline()
            candidate = _json(line)
            if (not isinstance(candidate, dict) or candidate.get('schema_version') != '1.0.0'
                    or candidate.get('validation_status') != 'valid' or candidate.get('split') != split
                    or type(candidate.get('r')) is not int or candidate['r'] != 8
                    or not isinstance(candidate.get('steps'), list) or len(candidate['steps']) != 8
                    or candidate.get('family') not in ('random', 'structured')):
                raise ValueError('invalid candidate shape')
            for name in ('context_id', 'curve_id', 'subgroup_id'):
                if candidate.get(name) != context[name]:
                    raise ValueError('candidate context mismatch')
            identifier = candidate.get('candidate_id')
            if (not isinstance(identifier, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,255}', identifier)
                    or identifier in identities['candidate_id']):
                raise ValueError('duplicate/invalid candidate identity')
            identities['candidate_id'].add(identifier)
            seen = set()
            for step in candidate['steps']:
                if not isinstance(step, dict) or set(step) != {'alpha', 'beta', 'x', 'y'}:
                    raise ValueError('invalid increment')
                alpha, beta = _integer(step['alpha'], q-1), _integer(step['beta'], q-1)
                actual = point({'x': step['x'], 'y': step['y']})
                expected = _add(_multiply(generator, alpha, p, a), _multiply(target, beta, p, a), p, a)
                if (alpha == beta == 0 or actual != expected or actual in seen
                        or (actual[0], -actual[1] % p) in seen):
                    raise ValueError('invalid/duplicate/inverse reconstructed increment')
                seen.add(actual)
            families[candidate['family']] += 1
    if set(splits) != {'train', 'validation', 'test'}:
        raise ValueError('missing dataset split')
    for name, actual in [('split_context_counts', splits), ('family_candidate_counts', families)]:
        claimed = manifest.get(name)
        if (not isinstance(claimed, dict) or any(type(v) is not int for v in claimed.values())
                or claimed != dict(actual)):
            raise ValueError('manifest distribution mismatch')
    return {'validator': 'bounded-generation.1', 'contexts_checked': 10, 'candidates_checked': 40,
            'increments_checked': 320, 'split_context_counts': dict(splits)}
