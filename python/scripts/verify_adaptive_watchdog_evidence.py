"""Independent local watchdog evidence checks; never writes AWS or rewrites proof."""
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator
from referencing import Registry,Resource


def main(directory):
    root=Path(__file__).resolve().parents[2];path=Path(directory).resolve()
    if not path.is_relative_to(root/'artifacts/step14b'):raise ValueError('local evidence required')
    load=lambda n:json.loads((path/(n+'.json')).read_text(encoding='utf-8'))
    digest=lambda b:'sha256:'+hashlib.sha256(b).hexdigest()
    compact=lambda o:json.dumps(o,separators=(',',':'),ensure_ascii=False).encode()
    proof=load('verification');scope=load('scope');active=load('active');stopping=load('stopping');final=load('session')
    assert proof['status']=='PASS_LOCAL_ADAPTIVE_WATCHDOG_HOST' and proof['awsCalls']==0 and proof['controllerTicks']==0
    assert proof['syntheticEcsTimeMoney'] is True and proof['scienceSuccess'] is False
    for name,pin in proof['sourcePins'].items():
        source=(root/name).resolve();assert source.is_relative_to(root) and digest(source.read_bytes())==pin
    schemas=[json.loads((root/'schemas/v14b'/(n+'.schema.json')).read_text()) for n in
        ('adaptive-task-dispatch','adaptive-watchdog-scope','adaptive-watchdog-result')]
    registry=Registry().with_resources((s['$id'],Resource.from_contents(s)) for s in schemas)
    Draft202012Validator(schemas[1],registry=registry).validate(scope)
    validator=Draft202012Validator(schemas[2],registry=registry)
    ticks=load('ticks');assert len(ticks)==5
    for tick in ticks:
        validator.validate(tick);assert tick['scopeHash']==digest(compact(scope))
    assert [t['healthyAt'] for t in ticks]==[1000,1001,1061,1062,1063]
    assert ticks[2]['inspected']==0 and ticks[2]['reconciledUnlisted']==1
    assert active['Cancelled'] is False and stopping['Cancelled'] is True and final['Cancelled'] is True
    assert len(final['Campaign']['Starts'])==1 and not stopping['Campaign']['Starts'][0]['TaskStopped']
    ticket=final['Campaign']['Starts'][0];assert ticket['TaskStopped'] and ticket['Outcome']==2 and ticket['ReservedMicroUsd']==100
    assert final['Campaign']['Starts'][0]['Token']==active['Campaign']['Starts'][0]['Token']
    before=load('task-before');after=load('task-after');assert before['lastStatus']=='RUNNING' and after['lastStatus']=='STOPPED'
    assert before['taskArn']==after['taskArn']==ticks[2]['stopRequested'][0]
    assert after['containers'][0]['exitCode']==137
    calls=load('ecs-calls');launches=[c for c in calls if c['command']=='RunTaskCommand'];stops=[c for c in calls if c['command']=='StopTaskCommand']
    assert len(launches)==len(stops)==1 and launches[0]['at']==1000 and stops[0]['at']==1061
    assert len([c for c in calls if c['at']==1066])==1
    assert all(c['command']!='RunTaskCommand' for c in calls if c['at']>1000)
    health=load('health');assert health['last_success']==health['adaptive_last_success']==1063
    assert health['adaptive_scope_hash']==digest(compact(scope))
    if proof.get('preRegistryLegacyHealthOnly'):
        pre=load('pre-registry')
        assert pre['result']['adaptiveReady'] is False and pre['health']['last_success']==1000
        assert not any(k in pre['health'] for k in ('adaptive_last_success','adaptive_version','adaptive_scope_hash'))
        assert proof['preRegistryUnlistedActiveSessionDenied'] is True
    result=dict(status='PASS_INDEPENDENT_ADAPTIVE_WATCHDOG_HOST',aws=False,synthetic_cloud_and_clock=True,
        controller_ticks=0,stop_sends=1,capacity_released_after_stopped=True,reserve_retained=100,
        verifier_sha256=digest(Path(__file__).read_bytes()))
    with (path/'independent-watchdog.json').open('x',encoding='utf-8') as handle:json.dump(result,handle,indent=2)
    print(json.dumps(result))


if __name__=='__main__':main(sys.argv[1])
