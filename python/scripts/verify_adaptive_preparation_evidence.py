"""Offline recheck of the local unfunded preparation inventory and linked scopes."""
import hashlib
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator
from referencing import Registry, Resource


def main(directory):
    root = Path(__file__).resolve().parents[2]
    path = Path(directory).resolve()
    if not path.is_relative_to(root/'artifacts/step14b'):
        raise ValueError('local evidence only')
    digest = lambda b: 'sha256:'+hashlib.sha256(b).hexdigest()
    load = lambda n: json.loads((path/(n+'.json')).read_bytes())
    proof, manifest = load('verification'), load('preparation')
    assert proof['status'] == 'PASS_LOCAL_UNFUNDED_ADAPTIVE_PREPARATION' and proof['awsCalls'] == 0
    assert proof['actualController'] and proof['cloudIdentityPriceAndParentSimulated'] and not proof['funded'] and not proof['launchAuthorized']
    for name, pin in proof['sourcePins'].items():
        source = (root/name).resolve()
        assert source.is_relative_to(root) and digest(source.read_bytes()) == pin
    names = ('adaptive-preparation', 'adaptive-controller-scope', 'adaptive-gateway-scope',
             'adaptive-watchdog-scope', 'adaptive-scientific-lineage', 'adaptive-task-dispatch')
    schemas = [json.loads((root/'schemas/v14b'/(n+'.schema.json')).read_text()) for n in names]
    registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in schemas)
    lookup = {s['$id']: s for s in schemas}
    for name in ('preparation', 'controller-scope', 'gateway-scope', 'watchdog-scope', 'scientific-lineage'):
        value = load('lineage' if name == 'scientific-lineage' else name)
        urn = 'urn:adaptive-rho:14B.adaptive-'+name+'.1'
        Draft202012Validator(lookup[urn], registry=registry).validate(value)
    assert digest((path/'preparation.json').read_bytes()) == proof['preparationHash']
    assert digest((path/'fixture.json').read_bytes()) == proof['fixtureHash']
    assert len(manifest['inventory']) == proof['artifactCount'] == 10
    for name, pin in manifest['inventory'].items():
        data = (path/name).read_bytes()
        assert len(data) == pin['bytes'] and digest(data) == pin['sha256']
    initial, intent, controller, gateway, watchdog = [load(n) for n in ('initial-session', 'admission-intent', 'controller-scope', 'gateway-scope', 'watchdog-scope')]
    assert initial['Revision'] == 0 and not initial['Cancelled']
    assert not initial['Campaign']['Starts'] and not initial['Tasks'] and not initial['Results']
    assert manifest['initialSessionHash'] == controller['initialSessionHash'] == digest((path/'initial-session.json').read_bytes())
    assert manifest['intentHash'] == controller['grantHash'] == gateway['grantHash'] == watchdog['campaigns'][-1]['grantHash'] == digest((path/'admission-intent.json').read_bytes())
    assert intent['funded'] is False and intent['launchAuthorized'] is False and intent['requiresFreshFinancialApproval'] is True
    assert intent['initialSessionHash'] == manifest['initialSessionHash'] and intent['parentDigest'] == manifest['parentDigest']
    assert intent['createRequestHash'] == manifest['inventory']['create-request.json']['sha256']
    assert intent['lineageHash'] == manifest['inventory']['lineage.json']['sha256']
    assert controller['runtime'] == gateway['identity']['runtime'] == watchdog['campaigns'][-1]['runtime']
    assert controller['sourceBundleHash'] == intent['sourceHash'] == digest((path/'source.json').read_bytes())
    spec = load('specification')
    assert intent['specification'] == spec and load('finalization-scope')['initialSessionHash'] == manifest['initialSessionHash']
    assert watchdog['campaigns'][:-1] == spec['watchdog']['existingCampaigns']
    schedule = spec['maximumTicks']*spec['scheduler']['taskTimeoutSeconds']+(spec['maximumTicks']-1)*spec['scheduler']['intervalSeconds']
    assert schedule == manifest['maximumScheduleSeconds'] <= spec['scheduler']['workflowTimeoutSeconds']
    states = load('controller-workflow')['States']
    tasks = [s for s in states.values() if s['Type'] == 'Task']
    assert len(tasks) == spec['maximumTicks'] and all('Retry' not in s and s['Resource'] == 'arn:aws:states:::lambda:invoke' for s in tasks)
    result = dict(status='PASS_INDEPENDENT_UNFUNDED_PREPARATION', aws=False, artifacts=10, funded=False, launch_authorized=False,
                  preparation_hash=proof['preparationHash'], verifier_sha256=digest(Path(__file__).read_bytes()))
    with (path/'independent-preparation.json').open('x', encoding='utf-8') as handle:
        json.dump(result, handle, indent=2)
    print(json.dumps(result))


if __name__ == '__main__':
    main(sys.argv[1])
