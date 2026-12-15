import io
import json
from copy import deepcopy
import pytest
from adaptive_rho.scientific_manifest_validator_v2 import load_stage_chain, STAGES
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.scientific_validator_s3_v2 import versioned_reader

C = 'v2-chain-test'
H = 'sha256:'+'a'*64


def setup(count=6, mutate=None):
    refs, objects, calls, checks = [], {}, [], []
    for stage in STAGES[:count]:
        prefix = f'jobs/v2/{stage}/{C}/{H[7:]}'
        names = ['result.json'] if stage == 'reduction' else ['manifest.json']
        if stage == 'training': names += ['accepted-model.onnx', 'dataset-metadata.json', 'v2-training-lineage.json']
        files = []
        for name in names:
            data = json.dumps({'name': name}).encode(); key = prefix+'/objects/'+_sha(data)[7:]
            objects[(key, 'v1')] = data
            files.append(dict(path=name, key=key, version_id='v1', sha256=_sha(data), bytes=len(data)))
        m = dict(schema_version='2.0.0', stage=stage, experiment_id=C, configuration_hash=H,
                 image_digest=H, dependencies=deepcopy(refs), files=files)
        if mutate: mutate(stage, m)
        data = json.dumps(m).encode(); key = prefix+'/manifest.json'
        objects[(key, 'v1')] = data
        refs.append(dict(stage=stage, experiment_id=C, configuration_hash=H, key=key, version_id='v1', sha256=_sha(data)))
    def read(key, version, cap):
        calls.append((key, version, cap)); return objects[(key, version)]
    def accepted(value):
        assert value == refs[:-1]; checks.append(deepcopy(value))
    kwargs = dict(campaign=C, configuration_hash=H, images={s:H for s in STAGES[:count]},
                  check_accepted=accepted, check_deadline=lambda:None)
    return refs, objects, calls, checks, read, kwargs


def test_six_stage_chain_and_capped_s3_streams():
    refs, objects, calls, checks, _, kwargs = setup()
    class Client:
        def get_object(self, **request):
            data = objects[(request['Key'], request['VersionId'])]
            assert request['ExpectedBucketOwner'] == '000000000000'
            calls.append(request)
            return dict(Body=io.BytesIO(data), VersionId='v1', ContentLength=len(data),
                        ResponseMetadata={'HTTPStatusCode':200})
    reader = versioned_reader(Client(), bucket='test-bucket', expected_owner='000000000000',
                              check_deadline=lambda:None, exact_length=False)
    result = load_stage_chain(refs, reader, **kwargs)
    assert tuple(result) == STAGES and len(checks) == 2 and len(calls) == 15


@pytest.mark.parametrize('kind', ['image', 'ancestor', 'path', 'alias', 'size', 'version', 'foreign_key', 'extra'])
def test_reject_bad_manifest_before_any_file_body(kind):
    def mutate(stage, m):
        if stage != 'evaluation': return
        f = m['files'][0]
        if kind == 'image': m['image_digest'] = 'sha256:'+'b'*64
        elif kind == 'ancestor': m['dependencies'][0]['version_id'] = 'other'
        elif kind == 'path': f['path'] = '../escape'
        elif kind == 'alias': f['path'] = 'CON.txt'
        elif kind == 'size': f['bytes'] = True
        elif kind == 'version': f['version_id'] = 'null'
        elif kind == 'foreign_key': f['key'] = f['key'].replace('/evaluation/', '/generation/')
        else: m['worker_verified'] = True
    refs, _, calls, _, read, kwargs = setup(2, mutate)
    with pytest.raises(ValueError): load_stage_chain(refs, read, **kwargs)
    assert all('/objects/' not in key for key, _, _ in calls)


def test_changed_accepted_record_after_reads_refuses_return():
    refs, _, _, _, read, kwargs = setup(2)
    calls = 0
    def changed(_):
        nonlocal calls
        calls += 1
        if calls == 2: raise ValueError('campaign revision changed')
    kwargs['check_accepted'] = changed
    with pytest.raises(ValueError, match='revision'): load_stage_chain(refs, read, **kwargs)


def test_failed_accepted_lookup_does_not_read():
    refs, _, calls, _, read, kwargs = setup(2)
    def denied(_): raise PermissionError('AccessDenied')
    kwargs['check_accepted'] = denied
    with pytest.raises(PermissionError): load_stage_chain(refs, read, **kwargs)
    assert calls == []


def test_corrupted_file_and_manifest():
    for manifest in (False, True):
        refs, objects, _, _, read, kwargs = setup(1)
        key = next(key for key in objects if key[0].endswith('/manifest.json') == manifest)
        objects[key] = b'wrong'
        with pytest.raises(ValueError, match='integrity'): load_stage_chain(refs, read, **kwargs)


def test_unordered_host_refs_never_read():
    refs, _, calls, _, read, kwargs = setup(2)
    refs.reverse()
    with pytest.raises(ValueError): load_stage_chain(refs, read, **kwargs)
    assert calls == []
