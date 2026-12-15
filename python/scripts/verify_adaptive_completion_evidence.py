"""Independent read-only audit of local paired completion. No AWS/credentials.

Cross-record/hash audit only; actual equation verification is separately recorded
by the Node QA runner invoking the pinned Python equation checker.
"""
import base64
import copy
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[2]


def sha(raw):
    if isinstance(raw, str):
        raw = raw.encode()
    return 'sha256:' + hashlib.sha256(raw).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def check(binding_raw, execution_raw, rows, objects, proof):
    b = json.loads(binding_raw)
    schema = json.loads((ROOT/'schemas/v14b/adaptive-parent-binding.schema.json').read_text())
    Draft202012Validator(schema).validate(b)
    assert b['executionEnvironment'] == 'local-simulation'
    assert proof['awsCalls'] == 0 and proof['billingVerified'] is False
    assert proof['bindingHash'] == sha(binding_raw)
    keys = [(row['pk'], row['sk']) for row in rows]
    assert len(set(keys)) == len(keys)
    db = dict(zip(keys, rows))
    pk, ak = 'SCIENTIFIC_CAMPAIGN#'+b['parentCampaign'], 'ADAPTIVE_CAMPAIGN#'+b['adaptiveCampaign']
    for row in rows:
        if 'canonical' in row:
            assert sha(row['canonical']) == row['digest']
    assert db[pk, 'ADAPTIVE_BINDING']['canonical'] == binding_raw
    parent = db[pk, 'STATE']
    assert parent['digest'] == b['parentDigest'] and parent['revision'] == b['parentRevision']
    assert not json.loads(parent['canonical'])['state']['cancelled']
    session, grant = db[ak, 'SESSION'], db[ak, 'GRANT']
    assert session['initial_digest'] == b['initialSessionHash'] and session['grant_hash'] == b['grantHash']
    assert grant['funded'] is True and grant['cancelled'] is False and grant['parent_binding_hash'] == sha(binding_raw)
    record = db[pk, 'ADAPTIVE_COMPLETION']
    assert record['version'] == '14B.adaptive-stage-pair.1'
    pair = json.loads(record['canonical'])
    assert set(pair) == {'schemaVersion', 'bindingHash', 'executionHash', 'reductionHash', 'sessionHash', 'pair'}
    assert pair['bindingHash'] == sha(binding_raw) and pair['sessionHash'] == session['digest']
    assert record['digest'] == proof['completionHash'] and pair['pair'] == proof['pair']
    execution = json.loads(execution_raw)
    assert pair['executionHash'] == sha(execution_raw)
    assert execution['lineageHash'] == b['lineageHash'] == sha(canonical(execution['lineage']))
    assert execution['lineage']['campaignDigest'] == b['parentDigest']
    assert execution['report']['sessionHash'] == session['digest']
    assert execution['initialSessionHash'] == b['initialSessionHash']
    for name in ('runtimeHash', 'runtimeInventoryHash', 'validatorSourceHash'):
        assert execution[name] == b[name]
    assert execution['report']['status'] == 'completed' and execution['report']['activeReservations'] == 0
    assert execution['billingVerified'] is False and execution['metricsIndependentlyVerified'] is False
    ancestors = execution['lineage']['dependencies']
    for ref in ancestors:
        assert json.loads(db[pk, 'STAGE_RESULT#'+ref['stage']]['artifact_canonical']) == ref
    read = lambda key, version: base64.b64decode(objects[canonical([key, version])], validate=True)
    for stage, path in [('execution', 'manifest.json'), ('reduction', 'result.json')]:
        ref = pair['pair'][stage]
        assert ref['stage'] == stage and ref['experiment_id'] == b['parentCampaign'] and ref['configuration_hash'] == b['configurationHash']
        stage_row = db[pk, 'STAGE_RESULT#'+stage]
        v = json.loads(stage_row['canonical'])
        assert stage_row['version'] == '14B.stage-result.2' and json.loads(stage_row['artifact_canonical']) == ref
        assert v['artifact'] == ref and v['completionHash'] == record['digest']
        assert v['inputDigest'] == b['inputDigest'] and v['validatorHash'] == b['validatorSourceHash']
        raw = read(ref['key'], ref['version_id'])
        assert sha(raw) == ref['sha256']
        manifest = json.loads(raw)
        assert manifest['stage'] == stage and manifest['image_digest'] == b['producerImageDigest']
        assert manifest['dependencies'] == ancestors
        assert len(manifest['files']) == 1 and manifest['files'][0]['path'] == path
        f = manifest['files'][0]
        value_raw = read(f['key'], f['version_id'])
        assert sha(value_raw) == f['sha256'] and len(value_raw) == f['bytes']
        assert sha(value_raw) == pair[stage+'Hash']
        if stage == 'execution':
            assert value_raw.decode() == execution_raw
        else:
            reduction = json.loads(value_raw)
            assert reduction['executionHash'] == pair['executionHash'] and reduction['datasetSplit'] == 'test'
            assert reduction['discreteLog'] == execution['discreteLog'] == proof['discreteLog']
            assert reduction['billingUsd'] is None and reduction['comparativeSpeedup'] is None
            assert reduction['billingVerified'] is False and reduction['reservationIsBilledCost'] is False
            assert reduction['attempts'] == len(execution['report']['attempts'])
            assert reduction['reservedMicroUsd'] == sum(a['reservedMicroUsd'] for a in execution['report']['attempts'])
        ancestors = [*ancestors, ref]
    callback = json.loads(db[pk, 'CALLBACK_INTENT#execution']['canonical'])
    assert callback['completionHash'] == record['digest'] and callback['inputDigest'] == b['inputDigest']
    assert callback['workflowExecutionArn'] == b['workflowExecutionArn']
    output = dict(schemaVersion='14B.adaptive-completion.1', experimentId=b['parentCampaign'], configurationHash=b['configurationHash'],
                  execution=pair['pair']['execution'], reduction=pair['pair']['reduction'], completionHash=record['digest'])
    assert sha(canonical(output)) == callback['outputHash']
    assert db['EXECUTION_GLOBAL', 'CAPACITY']['active'] == 0
    assert 'synthetic-local-capability-do-not-persist' not in canonical([rows, objects, proof])
    return dict(status='PASS_INDEPENDENT_ADAPTIVE_COMPLETION_AUDIT',
                awsCalls=0, completionHash=record['digest'], stageCount=2, billingVerified=False)


def load_check(folder):
    folder = Path(folder).resolve()
    assert folder.is_relative_to((ROOT/'artifacts/step14b').resolve())
    load = lambda name: json.loads((folder/name).read_text(encoding='utf-8'))
    args = [(folder/'binding.json').read_text(), (folder/'execution.json').read_text(),
            load('rows.json'), load('objects.json'), load('verification.json')]
    result = check(*args)
    rejected = 0
    for sk in ['STATE', 'ADAPTIVE_BINDING', 'SESSION', 'ADAPTIVE_COMPLETION', 'STAGE_RESULT#execution',
               'STAGE_RESULT#reduction', 'CALLBACK_INTENT#execution']:
        bad = copy.deepcopy(args)
        next(r for r in bad[2] if r['sk'] == sk)['digest'] = 'sha256:'+'0'*64
        try:
            check(*bad)
        except (AssertionError, ValueError, KeyError):
            rejected += 1
        else:
            raise AssertionError('auditor accepted corrupt '+sk)
    bad = copy.deepcopy(args)
    key = next(iter(bad[3]))
    bad[3][key] = base64.b64encode(b'corrupt').decode()
    try:
        check(*bad)
    except (AssertionError, ValueError, KeyError):
        rejected += 1
    else:
        raise AssertionError('auditor accepted changed object')
    assert rejected == 8
    if 'completionHost' in args[4]:
        host_args = copy.deepcopy(args)
        host_args[2] = load('host-rows.json')
        check_host(*host_args)
        for sk in ('RUNTIME_BINDING', 'ADAPTIVE_COMPLETION_HOST', 'CALLBACK_INTENT#execution', 'STAGE_RESULT#reduction'):
            bad = copy.deepcopy(host_args)
            next(r for r in bad[2] if r['sk'] == sk)['digest'] = 'sha256:'+'0'*64
            try:
                check_host(*bad)
            except (AssertionError, ValueError, KeyError):
                rejected += 1
            else:
                raise AssertionError('auditor accepted corrupt host '+sk)
    return {**result, 'adversarialCasesRejected': rejected}


def check_host(binding_raw, execution_raw, rows, objects, proof):
    check(binding_raw, execution_raw, rows, objects, proof)
    b = json.loads(binding_raw)
    pk = 'SCIENTIFIC_CAMPAIGN#'+b['parentCampaign']
    db = {(r['pk'], r['sk']): r for r in rows}
    host = proof['completionHost']
    assert host['concurrentInvocations'] == 4 and host['winners'] == host['callbackSends'] == 1
    assert host['lostClaimAckSends'] == 0 and host['readOnlyVerification'] is True
    assert host['syntheticRegistryLookup'] is True
    row = db[pk, 'ADAPTIVE_COMPLETION_HOST']
    assert row['version'] == '14B.adaptive-completion-host-intent.1'
    intent = json.loads(row['canonical'])
    assert intent['registryHash'] == host['registryHash'] == db[pk, 'RUNTIME_BINDING']['digest']
    assert intent['bindingHash'] == sha(binding_raw) and intent['inputDigest'] == b['inputDigest']
    assert intent['functionArn'] == host['functionArn']
    assert intent['owner'] == '11111111-1111-4111-8111-111111111111'


if __name__ == '__main__':
    assert len(sys.argv) == 2
    print(json.dumps(load_check(sys.argv[1])))
