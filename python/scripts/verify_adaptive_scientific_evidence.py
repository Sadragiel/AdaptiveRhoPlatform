"""Offline independent cross-check of saved lineage + real-worker local evidence.

No AWS clients, billing claim, or authority to accept a stage. No proof overwrites.
"""
import base64
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from adaptive_rho.adaptive_result_equation import verify_adaptive_equation


def main(fixture_directory, worker_directory):
    root = Path(__file__).resolve().parents[2]
    fixture, worker = Path(fixture_directory).resolve(), Path(worker_directory).resolve()
    if any(not p.is_relative_to(root/'artifacts/step14b') for p in (fixture, worker)):
        raise ValueError('local evidence paths required')
    load = lambda p: json.loads(p.read_bytes())
    digest = lambda b: 'sha256:'+hashlib.sha256(b).hexdigest()
    proof = load(worker/'scientific-finalization-verification.json')
    saved = load(fixture/'fixture.json')
    source_proof = load(fixture/'source-verification.json')
    source = load(fixture/'source.json')
    execution = load(worker/'scientific-execution.json')
    reduction = load(worker/'scientific-reduction.json')
    lineage = execution['lineage']
    assert proof['status'] == 'PASS_LOCAL_ADAPTIVE_SIX_STAGE_DATA_CHAIN' and proof['awsCalls'] == 0
    assert proof['parentStoreAndEcsSimulated'] is True and proof['scientificComparison'] is False
    assert digest((fixture/'fixture.json').read_bytes()) == proof['fixtureHash']
    for name, pin in proof['sourcePins'].items():
        path = (root/name).resolve()
        assert path.is_relative_to(root) and digest(path.read_bytes()) == pin
    names = ('adaptive-scientific-lineage', 'adaptive-scientific-execution', 'adaptive-scientific-reduction',
             'adaptive-campaign-report', 'adaptive-acceptance', 'adaptive-equation')
    schemas = {n: load(root/f'schemas/v14b/{n}.schema.json') for n in names}
    registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in schemas.values())
    for name, value in [('adaptive-scientific-lineage', lineage), ('adaptive-scientific-execution', execution), ('adaptive-scientific-reduction', reduction)]:
        Draft202012Validator(schemas[name], registry=registry).validate(value)
    assert lineage == load(fixture/'lineage.json') and lineage['dependencies'] == saved['refs']
    assert digest((fixture/'lineage.json').read_bytes()) == source_proof['lineageHash'] == execution['lineageHash']
    assert digest((fixture/'source.json').read_bytes()) == lineage['sourceBundleHash']
    assert digest((worker/'scientific-execution.json').read_bytes()) == proof['executionHash'] == reduction['executionHash']
    assert digest((worker/'scientific-reduction.json').read_bytes()) == proof['reductionHash']
    stage_files = {}
    read = lambda k, v: base64.b64decode(saved['objects'][json.dumps([k, v], separators=(',', ':'))], validate=True)
    for i, ref in enumerate(saved['refs']):
        raw = read(ref['key'], ref['version_id'])
        assert digest(raw) == ref['sha256']
        manifest = json.loads(raw)
        assert manifest['dependencies'] == saved['refs'][:i] and manifest['stage'] == ref['stage']
        assert manifest['experiment_id'] == lineage['campaign'] and manifest['configuration_hash'] == lineage['campaignConfigurationHash']
        for f in manifest['files']:
            data = read(f['key'], f['version_id'])
            assert len(data) == f['bytes'] and digest(data) == f['sha256']
            stage_files[ref['stage'], f['path']] = data
    assert digest(stage_files['training', 'accepted-model.onnx']) == lineage['modelHash']
    held = json.loads(stage_files['selection', 'v2-held-out.json'])
    context = stage_files['generation', held['context_path']]
    assert json.loads(context)['split'] == 'test' and digest(context) == lineage['contextHash']
    assert base64.b64decode(source['context']['base64'], validate=True) == context
    input_bytes = (worker/'input.json').read_bytes()
    input_doc = json.loads(input_bytes)
    assert input_doc['context'] == source['context'] and input_doc['policy'] == source['policy']
    session = load(worker/'session.json')
    assert digest((worker/'session.json').read_bytes()) == execution['report']['sessionHash']
    assert len(session['Campaign']['Starts']) == len(execution['report']['attempts']) == reduction['attempts'] == 2
    assert not session['Cancelled'] and all(t['TaskStopped'] and t['Outcome'] == 1 for t in session['Campaign']['Starts'])
    for i, attempt in enumerate(execution['report']['attempts']):
        output = (worker/f'result-{i}.json').read_bytes()
        acceptance = load(worker/f'acceptance-{i}.json')
        dispatch = load(worker/f'dispatch-{i}.json')
        assert attempt['acceptance'] == acceptance
        assert digest((worker/f'acceptance-{i}.json').read_bytes()) == attempt['terminalEvidenceHash']
        assert digest((worker/f'dispatch-{i}.json').read_bytes()) == acceptance['dispatchHash']
        assert dispatch['input']['sha256'] == digest(input_bytes) and acceptance['result']['sha256'] == digest(output)
        math = verify_adaptive_equation(input_bytes, output)
        assert math == acceptance['equation'] == execution['attestations'][i]['equation']
        assert math['equationVerified'] and math['discreteLog'] == '23' and math['datasetSplit'] == 'test'
    assert reduction['completedAttempts'] == 2 and reduction['failedAttempts'] == 0 and reduction['activeReservations'] == 0
    assert sum(t['ReservedMicroUsd'] for t in session['Campaign']['Starts']) == reduction['reservedMicroUsd'] == 200
    assert reduction['billingUsd'] is None and reduction['comparativeSpeedup'] is None
    result = dict(status='PASS_INDEPENDENT_ADAPTIVE_SCIENTIFIC_LINEAGE',aws=False,parent_and_ecs_simulated=True,
                  saved_upstream_semantic_replay=True,new_real_workers=2,held_out_equation='23G=Q',
                  execution_hash=proof['executionHash'],reduction_hash=proof['reductionHash'],
                  verifier_sha256=digest(Path(__file__).read_bytes()))
    with (worker/'independent-scientific.json').open('x', encoding='utf-8') as handle:
        json.dump(result, handle, indent=2)
    print(json.dumps(result))


if __name__ == '__main__':
    main(*sys.argv[1:])
