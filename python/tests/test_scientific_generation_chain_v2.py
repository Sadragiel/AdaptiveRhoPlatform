import json
import pytest
from test_scientific_training_chain_v2 import setup as training_setup
from adaptive_rho.scientific_generation_chain_v2 import verify_generation_chain
from adaptive_rho.scientific_validator_request_v2 import _sha

SETTINGS=b'{"schema_version":"1.0.0","experiment_id":"v2-9ea1efc6749545e39dbbc35fb87837e1","root_seed":2026090506,"context_count":10,"minimum_field_bits":9,"maximum_field_bits":11,"context_mode":"mixed","r_values":[8],"pool_size_per_context_per_r":4,"families":["random","structured"],"reject_inverse_pairs":true,"short_cycle_bound":0,"output_root":"artifacts/generation"}'


def setup(tamper=None):
    refs,read,_,kwargs,_=training_setup(tamper)
    kwargs.pop('source_hash'); kwargs['settings_hash']=_sha(SETTINGS)
    kwargs['images']={'generation':kwargs['images']['generation']}; calls=[]
    def accepted(refs): assert refs==[]; calls.append(True)
    kwargs['check_accepted']=accepted
    return refs[:1],read,kwargs,calls


def test_saved_csharp_settings_hash_and_generation_chain():
    refs,read,kwargs,calls=setup()
    result=verify_generation_chain(refs,read,SETTINGS,**kwargs)
    assert result['configuration_hash']=='sha256:fb4cabd4a1d468951e670b416fc1dc5ef31e5f9a2c31ed08a37b48813ec0602a'
    assert result['result']['increments_checked']==320 and len(calls)==3


@pytest.mark.parametrize('kind',['receipt','resume','checksum','extra'])
def test_outer_rehash_does_not_hide_generation_substitution(kind):
    def tamper(b):
        files=b['generation']
        if kind=='extra': files['unexpected.json']=b'{}'; return
        if kind=='checksum': files['manifest.sha256']=b'wrong'; return
        name='v2-generation-lineage.json' if kind=='receipt' else 'resume/000000.complete.json'
        value=json.loads(files[name]); value['configuration_hash']='sha256:'+'b'*64
        files[name]=json.dumps(value).encode()
    refs,read,kwargs,_=setup(tamper)
    with pytest.raises(ValueError): verify_generation_chain(refs,read,SETTINGS,**kwargs)


def test_settings_cannot_expand_generation_before_reads():
    refs,_,kwargs,_=setup(); settings=json.loads(SETTINGS); settings['context_count']=100
    raw=json.dumps(settings).encode(); kwargs['settings_hash']=_sha(raw)
    def no_read(*_): pytest.fail('read before bounded settings')
    with pytest.raises(ValueError): verify_generation_chain(refs,no_read,raw,**kwargs)
