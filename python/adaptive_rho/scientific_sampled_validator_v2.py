"""Independent sampled metrics, conditional on accepted generation and exact label.

Reuses the specified NumPy PCG64 stream, not the producer's evaluation code.
Coverage failures are independently reproduced; unknown failures fail closed.
This is not yet whole-stage acceptance.
"""
import hashlib
import math
import numpy as np
from adaptive_rho.scientific_semantic_validator_v2 import _integer, _add, _multiply
from adaptive_rho.scientific_spectral_validator_v2 import _tag, verify_exact_label


def _near(actual, expected):
    if type(actual) not in (int, float) or not math.isfinite(actual) or abs(actual-expected) > 1e-8:
        raise ValueError('sampled metric mismatch')


def verify_sampled_label(context, candidate, label, *, root_seed, check_deadline):
    if type(root_seed) is not int or not 0 <= root_seed < 2**63:
        raise ValueError('invalid trusted root seed')
    verify_exact_label(context, candidate, label, check_deadline=check_deadline)
    p, q, a = (_integer(context[name], bound) for name, bound in
               [('modulus', 2047), ('subgroup_order', 4096), ('a', 2046)])
    generator = tuple(_integer(context['generator'][axis], p-1) for axis in ('x', 'y'))
    increments = [tuple(_integer(step[axis], p-1) for axis in ('x', 'y')) for step in candidate['steps']]
    estimates = label.get('sampled_estimates')
    if not isinstance(estimates, list) or not 1 <= len(estimates) <= 2:
        raise ValueError('sample fidelity count mismatch')
    for level, estimate in enumerate(estimates):
        size = (64, 128)[level]
        if not isinstance(estimate, dict):
            raise ValueError('invalid estimate')
        for name, value in [('fidelity_level', level), ('sample_count', size)]:
            if type(estimate.get(name)) is not int or estimate[name] != value:
                raise ValueError('sample profile mismatch')
        repeats = estimate.get('repeat_estimates', [])
        failures = estimate.get('failures')
        if (not isinstance(repeats, list) or not isinstance(failures, list)
                or len(repeats)+len(failures) != 2
                or any(not isinstance(r, dict) or type(r.get('repeat')) is not int for r in repeats+failures)
                or sorted(r['repeat'] for r in repeats+failures) != [0, 1]):
            raise ValueError('sample repeat count mismatch')
        gaps = []
        for repeat in range(2):
            record = next((r for r in repeats if r['repeat'] == repeat), None)
            failure = next((r for r in failures if r['repeat'] == repeat), None)
            check_deadline()
            seed_text = f'{root_seed}:{context["context_id"]}:8:{level}:{repeat}'
            seed = int.from_bytes(hashlib.sha256(seed_text.encode()).digest()[:8], 'little') & (2**63-1)
            if (record if record is not None else failure).get('seed') != str(seed):
                raise ValueError('sample seed identity mismatch')
            scalars = np.random.Generator(np.random.PCG64(seed)).integers(0, q, size=size, dtype=np.int64)
            counts = np.zeros((8, 8), dtype=np.int64)
            for scalar in scalars:
                check_deadline()
                point = _multiply(generator, int(scalar), p, a)
                tag = _tag(point)
                counts[tag, _tag(_add(point, increments[tag], p, a))] += 1
            sources = counts.sum(axis=1)
            active = np.flatnonzero(sources + counts.sum(axis=0))
            if np.any(sources[active] == 0):
                missing = active[sources[active] == 0].tolist()
                expected_failure = {'repeat': repeat, 'seed': str(seed), 'error_type': 'ValueError',
                                    'error': f'sampled destination tags lack source observations: {missing}'}
                if failure != expected_failure or record is not None:
                    raise ValueError('sample coverage failure misreported')
                continue
            if failure is not None or record is None:
                raise ValueError('successful sample incorrectly reported as failure')
            matrix = counts[np.ix_(active, active)] / sources[active, None]
            n = len(active)
            eigen = np.sort(np.abs(np.linalg.eigvals(matrix)))[::-1]
            check_deadline()
            if not np.all(np.isfinite(eigen)) or abs(eigen[0]-1) > 1e-8:
                raise ValueError('sample eigensolver failed')
            gap = float(np.clip(1-eigen[1], 0, 1)) if n > 1 else 1.
            entropy = np.zeros_like(matrix)
            positive = matrix > 0
            entropy[positive] = -matrix[positive]*np.log(matrix[positive])
            metrics = {'spectral_gap': gap, 'max_row_sum_error': float(np.max(np.abs(matrix.sum(axis=1)-1))),
                       'row_imbalance': float(np.max(np.abs(sources[active]/size-1/n))),
                       'normalized_row_entropy': float(entropy.sum()/n/math.log(n)) if n > 1 else 0.,
                       **{f'short_return_probability_{k}': float(np.trace(np.linalg.matrix_power(matrix,k))/n) for k in (1,2,3)}}
            if (record.get('active_tags') != active.tolist() or record.get('empty_tags') != np.flatnonzero(sources == 0).tolist()
                    or type(record.get('matrix_dimension')) is not int or record['matrix_dimension'] != n):
                raise ValueError('sample matrix shape mismatch')
            for key, value in metrics.items():
                _near(record.get(key), value)
            leading = record.get('leading_eigenvalue_magnitudes')
            if not isinstance(leading, list) or len(leading) != min(5, n):
                raise ValueError('sample eigenvalue count mismatch')
            for actual, expected in zip(leading, eigen[:5]):
                _near(actual, expected)
            gaps.append(gap)
        expected_status = 'ok' if len(gaps) == 2 else 'partial_failure' if gaps else 'numerical_failure'
        if estimate.get('status') != expected_status:
            raise ValueError('sample failure status mismatch')
        if not gaps:
            if any(k in estimate for k in ('sampled_spectral_gap_mean', 'sampled_spectral_gap_std',
                                          'sampled_spectral_gap_ci95_half_width')):
                raise ValueError('empty sample has fabricated statistics')
            continue
        if (type(estimate.get('repeat_count')) is not int or estimate['repeat_count'] != 2
                or type(estimate.get('successful_repeats')) is not int or estimate['successful_repeats'] != len(gaps)):
            raise ValueError('sample success count mismatch')
        mean = sum(gaps)/len(gaps)
        std = math.sqrt(sum((v-mean)**2 for v in gaps)/(len(gaps)-1)) if len(gaps) > 1 else 0.
        _near(estimate.get('sampled_spectral_gap_mean'), mean)
        _near(estimate.get('sampled_spectral_gap_std'), std)
        _near(estimate.get('sampled_spectral_gap_ci95_half_width'), 1.96*std/math.sqrt(len(gaps)))
    return {'validator': 'bounded-sampled-label.1', 'levels_checked': len(estimates),
            'repeats_checked': 2*len(estimates)}


def verify_evaluation_group(context, candidates, labels, *, root_seed, confidence_half_width, check_deadline):
    """Verify four complete rows and the fixed top1/two-level adaptive policy.

    Host must authenticate context/candidate inputs and bound JSON bytes first.
    This does not validate timing measurements or dataset-wide manifest joins.
    """
    if (not isinstance(candidates, list) or not isinstance(labels, list) or len(candidates) != 4 or len(labels) != 4
            or type(confidence_half_width) not in (int, float) or not math.isfinite(confidence_half_width)
            or not 0 < confidence_half_width < 1):
        raise ValueError('invalid evaluation group profile')
    ids = [c.get('candidate_id') if isinstance(c, dict) else None for c in candidates]
    if any(not isinstance(v, str) for v in ids) or len(set(ids)) != 4:
        raise ValueError('duplicate candidate membership')
    for candidate, label in zip(candidates, labels):
        verify_sampled_label(context, candidate, label, root_seed=root_seed, check_deadline=check_deadline)
        q = _integer(context['subgroup_order'], 4096)
        alpha = np.array([_integer(s['alpha'], q-1)/q for s in candidate['steps']])
        beta = np.array([_integer(s['beta'], q-1)/q for s in candidate['steps']])
        cheap = label.get('cheap_features')
        expected = {'requires_transition_matrix': False, 'r': 8, 'family': candidate['family'],
                    'field_bits': context['field_bits'], 'subgroup_bits': math.ceil(math.log2(q)),
                    'model_mode': context['model_mode'], 'alpha_mean_normalized': float(alpha.mean()),
                    'alpha_std_normalized': float(alpha.std()), 'beta_mean_normalized': float(beta.mean()),
                    'beta_std_normalized': float(beta.std())}
        if not isinstance(cheap, dict) or set(cheap) != set(expected):
            raise ValueError('cheap feature contract mismatch')
        for key, value in expected.items():
            if type(value) is float:
                _near(cheap[key], value)
            elif type(cheap[key]) is not type(value) or cheap[key] != value:
                raise ValueError('cheap feature mismatch')
    active = set(range(4))
    expected_levels = [0]*4
    reasons = [None]*4
    for level in range(2):
        successful = []
        for index in sorted(active):
            if len(labels[index]['sampled_estimates']) <= level:
                raise ValueError('adaptive evaluation stopped prematurely')
            expected_levels[index] += 1
            estimate = labels[index]['sampled_estimates'][level]
            if estimate['status'] == 'ok':
                successful.append((index, estimate))
        if level == 1:
            for index in active:
                reasons[index] = 'maximum_fidelity'
            break
        if len(successful) <= 1:
            continue
        ordered = sorted(successful, key=lambda pair: -pair[1]['sampled_spectral_gap_mean'])
        winner = ordered[0][1]
        boundary = winner['sampled_spectral_gap_mean']-winner['sampled_spectral_gap_ci95_half_width']
        contenders = {i for i, e in ordered if e['sampled_spectral_gap_mean']+e['sampled_spectral_gap_ci95_half_width'] >= boundary}
        if winner['sampled_spectral_gap_ci95_half_width'] <= confidence_half_width and len(contenders) == 1:
            for index in active:
                reasons[index] = 'top_k_resolved'
            break
        for index in active-contenders:
            reasons[index] = 'confidence_dominated'
        active = contenders
    for index, label in enumerate(labels):
        if len(label['sampled_estimates']) != expected_levels[index] or label.get('adaptive_stop_reason') != reasons[index]:
            raise ValueError('adaptive evaluation trace mismatch')
    return {'validator': 'bounded-evaluation-group.1', 'labels_checked': 4,
            'sample_levels_checked': sum(expected_levels)}
