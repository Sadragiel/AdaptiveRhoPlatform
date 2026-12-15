import base64
import io
import json
import zipfile
from pathlib import Path
import pytest
from google.protobuf.message import DecodeError
from test_scientific_training_chain_v2 import setup as training_setup
from adaptive_rho.scientific_selection_chain_v2 import verify_selection_chain
from adaptive_rho.scientific_validator_request_v2 import _sha


def setup(tamper=None, configuration_hash=None):
    root=Path(__file__).parent/'fixtures/scientific-selection-chain-v2'
    raw=base64.b64decode(''.join(p.read_text().strip() for p in sorted(root.glob('input-*.b64'))))
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        files={n:archive.read(n) for n in archive.namelist()}
    settings=files.pop('settings.json')
    def add(bundles):
        bundles['selection']=files
        if tamper: tamper(bundles)
    refs,read,_,kwargs,_=training_setup(add, configuration_hash=configuration_hash)
    kwargs.pop('source_hash'); kwargs['settings_hash']=_sha(settings)
    calls=[]
    def accepted(predecessors):
        assert predecessors==refs[:3]; calls.append(True)
    kwargs['check_accepted']=accepted
    return refs,read,settings,kwargs,calls


def test_saved_selection_bundle_and_three_accepted_predecessors():
    refs,read,settings,kwargs,calls=setup()
    result=verify_selection_chain(refs,read,settings,**kwargs)
    assert result['replay']['policy_outputs_checked']==6
    assert len(calls)==3 and result['runtime_verified'] is False


@pytest.mark.parametrize('kind',['held','model','policy','manifest','receipt','trace','extra'])
def test_rehashed_objects_cannot_fake_selection(kind):
    def tamper(b):
        files=b['selection']
        if kind=='model': b['training']['accepted-model.onnx']=b'not onnx'; return
        if kind=='extra': files['extra.json']=b'{}'; return
        if kind=='trace': files['context-000009/decision-trace.json']=b'{}'; return
        name={'held':'v2-held-out.json','policy':'context-000009/selected-configurations/random.json',
              'manifest':'manifest.json','receipt':'v2-selection-lineage.json'}[kind]
        doc=json.loads(files[name])
        if kind=='held': doc['context_index']=0
        elif kind=='policy': doc['walk_configuration']['tag_mapping'][0]=1
        else: doc['model_sha256']='sha256:'+'b'*64
        files[name]=json.dumps(doc).encode()
    refs,read,settings,kwargs,_=setup(tamper)
    with pytest.raises((ValueError,DecodeError)):
        verify_selection_chain(refs,read,settings,**kwargs)


def test_wrong_settings_hash_before_reads():
    refs,_,settings,kwargs,_=setup(); kwargs['settings_hash']='sha256:'+'b'*64
    def no_read(*_): pytest.fail('read before settings check')
    with pytest.raises(ValueError): verify_selection_chain(refs,no_read,settings,**kwargs)


def test_revision_changed_during_replay():
    refs,read,settings,kwargs,_=setup(); calls=0
    def accepted(_):
        nonlocal calls
        calls+=1
        if calls==3: raise ValueError('changed revision')
    kwargs['check_accepted']=accepted
    with pytest.raises(ValueError,match='changed revision'):
        verify_selection_chain(refs,read,settings,**kwargs)
