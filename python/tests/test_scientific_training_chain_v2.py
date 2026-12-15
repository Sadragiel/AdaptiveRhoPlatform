import base64
import io
import json
import zipfile
from copy import deepcopy
from pathlib import Path
import pytest
from test_scientific_training_validator_v2 import fixture
from adaptive_rho.scientific_training_chain_v2 import verify_training_chain
from adaptive_rho.scientific_validator_request_v2 import _sha


def setup(tamper=None, configuration_hash=None):
    args, params = fixture()
    root = Path(__file__).parent/'fixtures/scientific-training-chain-v2'
    data = base64.b64decode(''.join(p.read_text().strip() for p in sorted(root.glob('inputs-*.b64'))))
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        bundles = {s:{n[len(s)+1:]:archive.read(n) for n in archive.namelist() if n.startswith(s+'/')}
                   for s in ('generation', 'evaluation')}
    bundles['training'] = args[0]
    if tamper: tamper(bundles)
    refs, objects = [], {}
    config = configuration_hash or 'sha256:'+'a'*64
    for stage, files in bundles.items():
        prefix = f'jobs/v2/{stage}/{params["campaign"]}/{config[7:]}'
        rows = []
        for path, content in files.items():
            key = prefix+'/objects/'+_sha(content)[7:]; objects[(key,'v1')] = content
            rows.append(dict(path=path,key=key,version_id='v1',sha256=_sha(content),bytes=len(content)))
        manifest = dict(schema_version='2.0.0',stage=stage,experiment_id=params['campaign'],
                        configuration_hash=config,image_digest=config,dependencies=deepcopy(refs),files=rows)
        content = json.dumps(manifest).encode(); key = prefix+'/manifest.json'; objects[(key,'v1')] = content
        refs.append(dict(stage=stage,experiment_id=params['campaign'],configuration_hash=config,
                         key=key,version_id='v1',sha256=_sha(content)))
    calls = []
    def accepted(predecessors):
        assert predecessors == refs[:2]; calls.append('checked')
    kwargs = {k:v for k,v in params.items() if k not in ('generation_hash','evaluation_hash')}
    kwargs.update(configuration_hash=config, images={s:config for s in bundles}, check_accepted=accepted)
    def read(key, version, cap):
        content=objects[(key,version)]; assert len(content)<=cap; return content
    return refs,read,args[1],kwargs,calls


def test_real_saved_training_through_versioned_manifest_chain():
    refs,read,settings,kwargs,calls=setup()
    result=verify_training_chain(refs,read,settings,**kwargs)
    assert result['selection']['accepted_seed']==29 and result['dataset']['rows_checked']==40
    assert len(calls)==3


@pytest.mark.parametrize('kind',['inner_hash','input_link','context_order','checkpoint'])
def test_rehashed_outer_manifest_does_not_hide_semantic_tampering(kind):
    def tamper(b):
        if kind=='checkpoint': b['training']['accepted-model.pt']=b['training']['checkpoints/seed-17.pt']; return
        stage='generation' if kind=='inner_hash' else 'evaluation'
        m=json.loads(b[stage]['manifest.json'])
        if kind=='inner_hash': m['entries'][0]['candidate_sha256']='sha256:'+'b'*64
        elif kind=='input_link': m['input_manifest_hash']='sha256:'+'b'*64
        else: m['entries'].reverse()
        b[stage]['manifest.json']=json.dumps(m).encode()
    refs,read,settings,kwargs,_=setup(tamper)
    with pytest.raises(ValueError): verify_training_chain(refs,read,settings,**kwargs)
