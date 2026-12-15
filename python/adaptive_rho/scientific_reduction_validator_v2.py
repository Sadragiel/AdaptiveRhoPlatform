"""Accept a bounded smoke report against host-authenticated execution ancestry.

No AWS access or provenance inference from worker flags. The host must establish
accepted execution, model identity and (for cloud runs) trusted stopped tasks.
"""
import json
import re
from adaptive_rho.scientific_semantic_validator_v2 import verify_execution_equation
from adaptive_rho.scientific_validator_request_v2 import _json, _sha


def verify_reduction(report_bytes, receipt_bytes, settings_bytes, context, aggregate,
                     *, campaign, configuration_hash, settings_hash, model_hash,
                     cloud_execution_accepted, check_deadline):
    check_deadline()
    for data in (report_bytes, receipt_bytes, settings_bytes):
        if type(data) is not bytes or not 0 < len(data) <= 1_000_000:
            raise ValueError('reduction byte budget exceeded')
    for value in (configuration_hash, settings_hash, model_hash):
        if type(value) is not str or not re.fullmatch(r'sha256:[a-f0-9]{64}', value):
            raise ValueError('invalid host hash')
    if _sha(settings_bytes) != settings_hash:
        raise ValueError('reduction settings hash mismatch')
    settings = _json(settings_bytes)
    kind = settings.get('kind')
    if kind not in ('local-two-process-smoke', 'cloud-two-process-smoke'):
        raise ValueError('unapproved reduction kind')
    expected_settings = {'schema_version': '2.0.0', 'experiment_id': campaign,
                         'configuration_hash': configuration_hash, 'kind': kind}
    canonical = lambda value: json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':'))
    if canonical(settings) != canonical(expected_settings):
        raise ValueError('reduction settings identity mismatch')
    cloud = kind == 'cloud-two-process-smoke'
    if type(cloud_execution_accepted) is not bool or cloud_execution_accepted is not cloud:
        raise ValueError('host execution provenance differs from report kind')
    if aggregate.get('aws_executed') is not cloud:
        raise ValueError('accepted aggregate environment mismatch')
    result = verify_execution_equation(context, aggregate, campaign, configuration_hash)
    expected = {'schema_version': '2.0.0', 'kind': kind, 'experiment_id': campaign,
                'configuration_hash': configuration_hash, 'solver_result': aggregate,
                'model_sha256': model_hash, 'discrete_log': result['discrete_log'],
                'solver_equation_verified': True, 'aws_executed': cloud, 'billing_usd': None,
                'note': 'Integration smoke only; no speedup, scale or dissertation evidence claim.'}
    if canonical(_json(report_bytes)) != canonical(expected):
        raise ValueError('reduction report differs from accepted inputs')
    expected_receipt = {'schema_version': '2.0.0', 'stage': 'reduction',
                        'experiment_id': campaign, 'settings_sha256': settings_hash,
                        'result_sha256': _sha(report_bytes), 'solver_equation_verified': True}
    if canonical(_json(receipt_bytes)) != canonical(expected_receipt):
        raise ValueError('reduction receipt mismatch')
    check_deadline()
    return {'report_sha256': _sha(report_bytes), 'model_sha256': model_hash,
            'discrete_log': result['discrete_log'], 'equation_verified': True,
            'aws_executed': cloud, 'billing_verified': False}
