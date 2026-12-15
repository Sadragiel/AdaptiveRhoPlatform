"""Pure bounded independent execution-equation check; no AWS or file writes.

Transport must first verify immutable input versions, hashes and accepted ancestry.
This is NOT yet the six-stage Lambda handler or evidence of cloud execution.
"""
import re


def _integer(value, upper):
    if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,3}', value):
        raise ValueError('noncanonical bounded integer')
    number = int(value)
    if number > upper:
        raise ValueError('integer outside smoke bound')
    return number


def _prime(n):
    return n >= 2 and all(n % d for d in range(2, int(n ** .5) + 1))


def _add(left, right, p, a):
    if left is None:
        return right
    if right is None:
        return left
    x, y = left
    u, v = right
    if x == u and (y + v) % p == 0:
        return None
    numerator, denominator = ((3 * x * x + a, 2 * y) if left == right else (v - y, u - x))
    slope = numerator * pow(denominator % p, -1, p) % p
    out_x = (slope * slope - x - u) % p
    return out_x, (slope * (x - out_x) - y) % p


def _multiply(point, scalar, p, a):
    result = None
    while scalar:
        if scalar & 1:
            result = _add(result, point, p, a)
        point = _add(point, point, p, a)
        scalar //= 2
    return result


def verify_execution_equation(context, aggregate, campaign, configuration_hash):
    """Recompute xG=Q, never accept a worker's verified flag by itself.

    Prime-field short Weierstrass / prime subgroup / fixed two-partition smoke.
    Work is bounded before primality tests or scalar multiplication. Results of
    unsuccessful partitions may coexist with one successful collision recovery.
    """
    if (not isinstance(campaign, str) or not re.fullmatch(r'v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}', campaign)
            or not isinstance(configuration_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', configuration_hash)):
        raise ValueError('invalid campaign identity')
    if not isinstance(context, dict) or not isinstance(aggregate, dict):
        raise ValueError('invalid documents')
    p = _integer(context.get('modulus'), 4096)
    q = _integer(context.get('subgroup_order'), 4096)
    if p <= 3 or not _prime(p) or not _prime(q) or context.get('split') != 'test':
        raise ValueError('requires prime bounded held-out group')
    a, b = _integer(context.get('a'), p - 1), _integer(context.get('b'), p - 1)
    if (4 * a ** 3 + 27 * b ** 2) % p == 0:
        raise ValueError('singular curve')
    def point(name):
        value = context.get(name)
        if not isinstance(value, dict) or set(value) != {'x', 'y'}:
            raise ValueError('invalid finite point')
        x, y = _integer(value['x'], p - 1), _integer(value['y'], p - 1)
        if (y * y - x ** 3 - a * x - b) % p:
            raise ValueError('point off curve')
        return x, y
    generator, target = point('generator'), point('target')
    if _multiply(generator, q, p, a) is not None or _multiply(target, q, p, a) is not None:
        raise ValueError('subgroup mismatch')
    context_id = context.get('context_id')
    if not isinstance(context_id, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,255}', context_id):
        raise ValueError('invalid context identity')
    walk_hash = aggregate.get('walk_configuration_hash')
    if (aggregate.get('schema_version') != '2.0.0' or aggregate.get('experiment_id') != campaign
            or aggregate.get('configuration_hash') != configuration_hash or aggregate.get('verified') is not True
            or not isinstance(walk_hash, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', walk_hash)):
        raise ValueError('aggregate identity mismatch')
    solvers = aggregate.get('solver_results')
    if not isinstance(solvers, list) or len(solvers) != 2:
        raise ValueError('requires two partitions')
    answers = []
    for result in solvers:
        if (not isinstance(result, dict) or result.get('context_id') != context_id
                or result.get('experiment_id') != campaign or result.get('configuration_hash') != walk_hash
                or type(result.get('verified')) is not bool):
            raise ValueError('solver identity mismatch')
        if result['verified']:
            scalar = _integer(result.get('discrete_log'), q - 1)
            if _multiply(generator, scalar, p, a) != target:
                raise ValueError('discrete logarithm equation failed')
            answers.append(scalar)
    if not answers or len(set(answers)) != 1:
        raise ValueError('missing or inconsistent solution')
    return {'validator': 'bounded-execution-equation.1', 'equation_verified': True,
            'discrete_log': str(answers[0]), 'partitions_checked': 2}
