"""Read-only-independent assertions; output file is insert-once local evidence."""
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator
from referencing import Registry, Resource


def main(directory):
    root=Path(__file__).resolve().parents[2];path=Path(directory).resolve()
    if not path.is_relative_to(root/'artifacts/step14b'):
        raise ValueError('requires local evidence directory')
    load=lambda name:json.loads((path/(name+'.json')).read_text(encoding='utf-8'))
    digest=lambda raw:'sha256:'+hashlib.sha256(raw).hexdigest()
    compact=lambda obj:json.dumps(obj, separators=(',', ':'), ensure_ascii=False).encode()
    proof=load('verification');scope=load('scope');state=load('session');pending=load('pending');scaled=load('scaled')
    assert proof['status']=='PASS_LOCAL_ADAPTIVE_CONTROLLER_HOST' and proof['awsCalls']==0
    assert proof['syntheticEcsS3TimeTelemetryMoney'] is True and proof['scienceSuccess'] is False
    for name,pin in proof['sourcePins'].items():
        file=(root/name).resolve();assert file.is_relative_to(root) and digest(file.read_bytes())==pin
    schemas=[json.loads((root/'schemas/v14b'/(name+'.schema.json')).read_text()) for name in
             ('adaptive-task-dispatch','adaptive-controller-scope','adaptive-tick-result')]
    registry=Registry().with_resources((s['$id'],Resource.from_contents(s)) for s in schemas)
    Draft202012Validator(schemas[1],registry=registry).validate(scope)
    result_schema=Draft202012Validator(schemas[2],registry=registry)
    previous=0
    for item in load('ticks'):
        assert item.pop('replayed') is False;result_schema.validate(item)
        assert item['campaign']==scope['campaign'] and item['costEvidenceHash']==scope['cost']['evidenceHash']
        assert item['estimatedCostMicroUsd']>=previous;previous=item['estimatedCostMicroUsd']
        residual=item['estimatedCostMicroUsd']-scope['cost']['fixedMicroUsd']-(item['sequence']+1)*scope['cost']['perTickMicroUsd']
        assert residual>=0 and residual%scope['cost']['perStartMicroUsd']==0
    assert load('replay')['replayed'] is True
    assert pending['Campaign']['Boundary']['Plan']['Parameters']['WorkerCount']==1
    assert scaled['Campaign']['Boundary']['Plan']==pending['Campaign']['Boundary']['Pending']['Target']
    assert scaled['Campaign']['Boundary']['Plan']['Parameters']['WorkerCount']==2
    assert sum(not t['TaskStopped'] for t in scaled['Campaign']['Starts'])==2
    starts=state['Campaign']['Starts'];assert len(starts)==3 and all(t['TaskStopped'] and t['Outcome']==2 for t in starts)
    assert sum(t['ReservedMicroUsd'] for t in starts)==300
    puts=[c for c in load('s3-calls') if c['command']=='PutObjectCommand'];assert len(puts)==2
    inputs=[load('input-'+str(i)) for i in range(2)]
    for item in inputs:
        assert digest(compact(item['bundle']))==item['sha256']
        assert item['key'].endswith('/inputs/'+item['sha256'][7:]+'.json')
        assert item['bundle']['configuration_hash']==scope['configurationHash']
    assert inputs[0]['bundle']['context']==inputs[1]['bundle']['context']
    assert inputs[0]['bundle']['policy']==inputs[1]['bundle']['policy']
    assert inputs[0]['bundle']['settings']['walk_count']==inputs[1]['bundle']['settings']['walk_count']
    launches=[c for c in load('ecs-calls') if c['command']=='RunTaskCommand'];assert len(launches)==3
    assert len({c['input']['clientToken'] for c in launches})==3
    result=dict(status='PASS_INDEPENDENT_ADAPTIVE_CONTROLLER_HOST',synthetic_cloud_and_telemetry=True,aws=False,
                desired_workers=[1,2],attempts=3,immutable_epoch_inputs=2,reserve_retained=300,
                verifier_sha256=digest(Path(__file__).read_bytes()))
    with (path/'independent-controller.json').open('x',encoding='utf-8') as handle:json.dump(result,handle,indent=2)
    print(json.dumps(result))


if __name__=='__main__':main(sys.argv[1])
