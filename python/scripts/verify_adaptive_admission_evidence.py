"""Independent local accounting audit. No AWS, pricing or invoice claims."""
import copy
import hashlib
import json
import math
import sys
from pathlib import Path


def canonical(v):
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def sha(raw):
    return 'sha256:' + hashlib.sha256(raw.encode()).hexdigest()


def check(d):
    proof, before, after, review, plan, b, prepared = (d[n] for n in ('verification', 'before', 'after', 'review', 'budget', 'binding', 'prepared'))
    assert proof['awsCalls'] == 0 and proof['launchAuthorized'] is False and proof['billingVerified'] is False
    assert proof['commits'] == 1 and proof['concurrentWriters'] == 4
    index = lambda rows: {(r['pk'], r['sk']): r for r in rows}
    old, db = index(before), index(after)
    assert len(db) == len(after) == len(before)+5 and len(old) == len(before)
    for key, row in old.items():
        if key[1] != 'EXECUTION_RESERVATIONS':
            assert db[key] == row
    for row in after:
        if 'canonical' in row:
            assert sha(row['canonical']) == row['digest']
    manifest = json.loads(prepared['manifest'])
    assert review['preparationHash'] == sha(prepared['manifest'])
    assert review['bindingHash'] == sha(canonical(b)) and review['budgetPlanHash'] == sha(canonical(plan))
    assert not manifest['funded'] and not manifest['launchAuthorized']
    assert len(manifest['inventory']) == len(prepared['artifacts']) == 10
    for name, entry in manifest['inventory'].items():
        raw = prepared['artifacts'][name]
        assert sha(raw) == entry['sha256'] and len(raw.encode()) == entry['bytes']
    ak, pk = 'ADAPTIVE_CAMPAIGN#'+b['adaptiveCampaign'], 'SCIENTIFIC_CAMPAIGN#'+b['parentCampaign']
    grant, session, receipt = (db[ak, k] for k in ('GRANT', 'SESSION', 'ADMISSION'))
    value = json.loads(receipt['canonical'])
    assert value['reviewHash'] == sha(canonical(review)) and value['preparationHash'] == review['preparationHash']
    assert value['bindingHash'] == grant['parent_binding_hash'] == review['bindingHash']
    assert value['grantHash'] == grant['grant_hash'] == session['grant_hash'] == b['grantHash'] == manifest['intentHash']
    assert receipt['digest'] == grant['admission_hash'] == proof['admissionHash']
    assert value['funded'] is True and value['launchAuthorized'] is False
    assert grant['funded'] is True and grant['cancelled'] is False and grant['adaptive_launch_enabled'] is False
    assert session['canonical'] == prepared['artifacts']['initial-session.json']
    assert session['revision'] == 0 and session['digest'] == session['initial_digest'] == b['initialSessionHash']
    state = json.loads(session['canonical'])
    assert not state['Cancelled'] and not state['Campaign']['Starts'] and not state['Tasks']
    assert db[pk, 'ADAPTIVE_BINDING']['canonical'] == canonical(b)
    assert db['ADMISSION#'+b['adaptiveCampaign'], 'STATE']['admission_hash'] == receipt['digest']
    assert db['EXECUTION_GLOBAL', 'CAPACITY']['active'] == 0
    scope = json.loads(prepared['artifacts']['controller-scope.json'])
    assert grant['maximum_progress_samples'] == scope['maximumSamples']
    assert grant['progress_interval_ms'] == scope['progressIntervalMilliseconds']
    # Independent expansion: eight readiness probes, one bootstrap, three fixed
    # guards, and one guard plus one publish per report (including final).
    assert plan['lambdas']['gateway']['calls'] >= scope['maximumStarts']*(12+2*scope['maximumSamples'])
    allocation = value['allocation']
    workers = scope['maximumStarts']
    seconds = max(60, scope['runtime']['taskSeconds']+60+scope['runtime']['stopGraceSeconds'])
    rate = plan['rates']['cpuMicroUsdPerSecond'] + 2*plan['rates']['memoryMicroUsdPerGiBSecond'] + plan['rates']['ipv4MicroUsdPerSecond']
    worker_cost = workers*seconds*rate
    lambda_cost = {name: v['calls']*(math.ceil(v['memoryMiB']*(v['timeoutSeconds']+v['initializationSeconds'])*plan['lambdaGiBSecondMicroUsd']/1024)+plan['lambdaRequestMicroUsd']) for name, v in plan['lambdas'].items()}
    transitions = plan['maximumTransitions']*plan['transitionMicroUsd']
    total = worker_cost+sum(lambda_cost.values())+transitions+sum(plan['otherServices'].values())
    assert allocation['workerMinimumMicroUsd'] == worker_cost and allocation['lambdaCosts'] == lambda_cost
    assert allocation['transitionsMicroUsd'] == transitions and allocation['otherServices'] == plan['otherServices']
    assert allocation['modelMinimumMicroUsd'] == total and allocation['refundMicroUsd'] == 0
    assert allocation['additionalReservedMicroUsd'] == scope['cost']['maximumMicroUsd'] >= total
    assert allocation['parentReservedMicroUsd'] == review['parentReservedMicroUsd']
    combined = review['parentReservedMicroUsd'] + scope['cost']['maximumMicroUsd']
    assert allocation['combinedReservedMicroUsd'] == proof['combinedReservedMicroUsd'] == combined <= 1_000_000
    month = ('MONTH#'+review['month'], 'EXECUTION_RESERVATIONS')
    assert db[month]['reserved_micro_usd'] == old[month]['reserved_micro_usd'] + allocation['additionalReservedMicroUsd'] <= 4_000_000
    assert review['observedAccountCostMicroUsd']+db[month]['reserved_micro_usd'] <= 20_000_000
    assert not allocation['launchAuthorized'] and not allocation['billingVerified']
    if 'runtimeRegistry' in proof:
        runtime, rows = d['runtime-package'], d['runtime-rows']
        registered = index(rows)
        assert len(registered) == len(rows) == len(db)+1
        for key, row in db.items():
            assert registered[key] == row
        entry = registered[pk, 'RUNTIME_BINDING']
        assert entry['version'] == '14B.adaptive-runtime-binding.1'
        assert sha(entry['canonical']) == entry['digest'] == proof['runtimeRegistry']['registryHash']
        locator = json.loads(entry['canonical'])
        package_raw = canonical(runtime)
        assert locator['packageHash'] == sha(package_raw) == proof['runtimeRegistry']['packageHash']
        assert locator['bytes'] == len(package_raw.encode())
        assert locator['parentCampaign'] == b['parentCampaign'] and locator['adaptiveCampaign'] == b['adaptiveCampaign']
        assert locator['key'] == f"adaptive/{b['adaptiveCampaign']}/configuration/{locator['packageHash'][7:]}.json"
        assert locator['version'] not in ('', 'null')
        assert locator['admissionHash'] == receipt['digest'] and locator['bindingHash'] == sha(canonical(b))
        assert runtime['prepared'] == prepared and runtime['bindingRaw'] == canonical(b)
        assert runtime['schemaVersion'] == '14B.adaptive-runtime-package.1'
        work = json.loads(runtime['work'])
        assert 'task_token' not in work and len(work['callback_token_hash']) == 71
        assert proof['runtimeRegistry']['commits'] == proof['runtimeRegistry']['objectsCreated'] == 1
    return {'status': 'PASS_INDEPENDENT_LOCAL_ADMISSION_AUDIT', 'combinedReservedMicroUsd': combined, 'awsCalls': 0}


def main():
    root = Path(sys.argv[1]).resolve()
    names = ('verification', 'before', 'after', 'review', 'budget', 'binding', 'prepared')
    d = {n: json.loads((root/(n+'.json')).read_text(encoding='utf-8')) for n in names}
    if 'runtimeRegistry' in d['verification']:
        d.update({n: json.loads((root/(n+'.json')).read_text(encoding='utf-8')) for n in ('runtime-package', 'runtime-rows')})
    result = check(d)
    for case in range(10):
        v = copy.deepcopy(d)
        if case == 0:
            next(r for r in v['after'] if r['sk'] == 'EXECUTION_RESERVATIONS')['reserved_micro_usd'] -= 1
        elif case == 1:
            next(r for r in v['after'] if r['sk'] == 'GRANT')['adaptive_launch_enabled'] = True
        elif case == 2:
            v['prepared']['artifacts']['initial-session.json'] = '{}'
        elif case == 3:
            v['after'].pop()
        elif case == 4:
            v['review']['observedAccountCostMicroUsd'] += 1
        elif case == 5:
            v['budget']['rates']['ipv4MicroUsdPerSecond'] = 0
        elif case == 6:
            v['binding']['parentDigest'] = 'sha256:'+'9'*64
        elif case == 7:
            next(r for r in v['after'] if r['sk'] == 'CAPACITY')['active'] = 1
        elif case == 8:
            next(r for r in v['after'] if r['sk'] == 'GRANT')['maximum_progress_samples'] = 0
        else:
            next(r for r in v['after'] if r['sk'] == 'GRANT')['progress_interval_ms'] = 0
        try:
            check(v)
        except (AssertionError, KeyError, ValueError):
            continue
        raise AssertionError(f'corruption {case} accepted')
    extra = 0
    if 'runtimeRegistry' in d['verification']:
        for case in range(5):
            v = copy.deepcopy(d)
            if case == 0:
                v['runtime-package']['work'] = '{}'
            elif case == 1:
                v['runtime-package']['completionFunctionArn'] += '9'
            elif case == 2:
                v['runtime-rows'].pop()
            elif case == 3:
                next(r for r in v['runtime-rows'] if r['sk'] == 'RUNTIME_BINDING')['digest'] = 'sha256:'+'0'*64
            else:
                next(r for r in v['runtime-rows'] if r['sk'] == 'GRANT')['adaptive_launch_enabled'] = True
            try:
                check(v)
            except (AssertionError, KeyError, ValueError):
                extra += 1
                continue
            raise AssertionError(f'registry corruption {case} accepted')
    print(json.dumps({**result, 'corruptionsRejected': 10+extra}))


if __name__ == '__main__':
    main()
