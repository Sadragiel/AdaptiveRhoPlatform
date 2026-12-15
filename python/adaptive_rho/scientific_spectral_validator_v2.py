"""Independent exact reduced-tag check, not full evaluation-stage acceptance.

Requires previously accepted generation semantics. Reconstructs transitions with
independent arithmetic; NumPy eigvals is used instead of the producer's SciPy API.
Both libraries may share LAPACK: this is not independent numerical software.
"""
import hashlib
import math
import numpy as np
from adaptive_rho.scientific_semantic_validator_v2 import _integer, _prime, _add


def _tag(point):
    if point is None:
        return 0
    parts = []
    for number in point:
        raw = number.to_bytes(max(1, (number.bit_length()+7)//8), 'big')
        parts.extend((len(raw).to_bytes(4, 'big'), raw))
    return int.from_bytes(hashlib.sha256(b''.join(parts)).digest()[:8], 'big') % 8


def verify_exact_label(context, candidate, label, *, check_deadline):
    if not all(isinstance(x, dict) for x in (context, candidate, label)) or not callable(check_deadline):
        raise ValueError('invalid exact label input')
    if (label.get('schema_version') != '1.0.0' or label.get('evaluator_version') != 'step07.1'
            or type(candidate.get('r')) is not int or candidate['r'] != 8
            or type(label.get('r')) is not int or label['r'] != 8
            or not isinstance(candidate.get('steps'), list) or len(candidate['steps']) != 8):
        raise ValueError('unsupported exact profile')
    for key in ('context_id', 'curve_id', 'subgroup_id', 'split'):
        if key not in context or candidate.get(key) != context[key] or label.get(key) != context[key]:
            raise ValueError('label context mismatch')
    for key in ('candidate_id', 'configuration_hash', 'family'):
        if key not in candidate or label.get(key) != candidate[key]:
            raise ValueError('label candidate mismatch')
    p, q = _integer(context.get('modulus'), 2047), _integer(context.get('subgroup_order'), 4096)
    if p < 256 or not _prime(p) or not _prime(q):
        raise ValueError('exact group exceeds smoke profile')
    a = _integer(context.get('a'), p-1)
    generator = tuple(_integer(context['generator'][axis], p-1) for axis in ('x', 'y'))
    increments = [tuple(_integer(step[axis], p-1) for axis in ('x', 'y')) for step in candidate['steps']]
    counts = np.zeros((8, 8), dtype=np.int64)
    point = None
    for index in range(q):
        if index % 32 == 0:
            check_deadline()
        source = _tag(point)
        destination = _tag(_add(point, increments[source], p, a))
        counts[source, destination] += 1
        point = _add(point, generator, p, a)
    if point is not None:
        raise ValueError('generator order mismatch')
    sources = counts.sum(axis=1)
    active = np.flatnonzero((sources + counts.sum(axis=0)) > 0)
    if np.any(sources[active] == 0):
        raise ValueError('exact transition has unobserved source tag')
    matrix = counts[np.ix_(active, active)] / sources[active, None]
    check_deadline()
    magnitudes = np.sort(np.abs(np.linalg.eigvals(matrix)))[::-1]
    check_deadline()
    size = len(active)
    if not np.all(np.isfinite(magnitudes)) or abs(magnitudes[0]-1) > 1e-8:
        raise ValueError('independent eigensolver failed')
    positive = matrix > 0
    entropy = np.zeros_like(matrix)
    entropy[positive] = -matrix[positive] * np.log(matrix[positive])
    expected = {
        'exact_spectral_gap': float(np.clip(1-magnitudes[1], 0, 1)) if size > 1 else 1.,
        'exact_max_row_sum_error': float(np.max(np.abs(matrix.sum(axis=1)-1))),
        'exact_row_imbalance': float(np.max(np.abs(sources[active]/q - 1/size))),
        'exact_normalized_row_entropy': float(np.mean(entropy.sum(axis=1))/math.log(size)) if size > 1 else 0.,
        **{f'exact_short_return_probability_{power}': float(np.trace(np.linalg.matrix_power(matrix, power))/size)
           for power in (1, 2, 3)}}
    result = label.get('exact_result')
    if (not isinstance(result, dict) or result.get('status') != 'ok'
            or type(result.get('enumerated_states')) is not int or result['enumerated_states'] != q
            or type(result.get('exact_matrix_dimension')) is not int or result['exact_matrix_dimension'] != size
            or result.get('active_tags') != active.tolist()
            or result.get('empty_tags') != np.flatnonzero(sources == 0).tolist()):
        raise ValueError('exact result shape/status mismatch')
    def compare(actual, expected):
        if type(actual) not in (float, int) or not math.isfinite(actual) or abs(actual-expected) > 1e-8:
            raise ValueError('exact numerical result mismatch')
    for key, value in expected.items():
        compare(result.get(key), value)
    leading = result.get('exact_leading_eigenvalue_magnitudes')
    if not isinstance(leading, list) or len(leading) != min(5, size):
        raise ValueError('exact eigenvalue count mismatch')
    for actual, expected_value in zip(leading, magnitudes[:5]):
        compare(actual, expected_value)
    return {'validator': 'bounded-exact-label.1', 'candidate_id': candidate['candidate_id'],
            'enumerated_states': q, 'exact_spectral_gap': expected['exact_spectral_gap']}
